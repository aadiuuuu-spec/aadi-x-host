import { query, withTransaction } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import type { ProjectRow } from "@/lib/ownership";

export const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const MAX_ENV_KEYS = 64;
export const MAX_ENV_VALUE_BYTES = 8 * 1024;

export type PlanLimits = {
  maxApps: number;
  maxCpu: number;
  maxMemoryMb: number;
  maxDiskMb: number;
  maxConcurrentBuilds: number;
};

const FALLBACK_LIMITS: PlanLimits = {
  maxApps: 5,
  maxCpu: 0.5,
  maxMemoryMb: 512,
  maxDiskMb: 1024,
  maxConcurrentBuilds: 1,
};

export async function planLimits(planName: string): Promise<PlanLimits> {
  const result = await query<{
    max_apps: number;
    max_cpu: string;
    max_memory_mb: number;
    max_disk_mb: number;
    max_concurrent_builds: number;
  }>("select max_apps, max_cpu, max_memory_mb, max_disk_mb, max_concurrent_builds from plans where name = $1", [
    planName,
  ]);
  if (!result.rowCount) return FALLBACK_LIMITS;
  const row = result.rows[0];
  return {
    maxApps: row.max_apps,
    maxCpu: Number(row.max_cpu),
    maxMemoryMb: row.max_memory_mb,
    maxDiskMb: row.max_disk_mb,
    maxConcurrentBuilds: row.max_concurrent_builds,
  };
}

export async function effectiveLimits(project: ProjectRow, planName: string) {
  const plan = await planLimits(planName);
  return {
    cpu: project.cpu_limit === null ? plan.maxCpu : Number(project.cpu_limit),
    memoryMb: project.memory_limit_mb ?? plan.maxMemoryMb,
    diskMb: project.disk_limit_mb ?? plan.maxDiskMb,
  };
}

export function serializeProject(row: ProjectRow) {
  return {
    id: row.id,
    name: row.name,
    fullName: row.repo_full_name,
    private: row.is_private,
    url: row.repo_url,
    defaultBranch: row.default_branch,
    runtime: row.runtime,
    status: row.latest_status || (row.runtime_app_id ? "Queued" : "Not deployed"),
    runtimeAppId: row.runtime_app_id,
    sourceType: row.source_type,
    rootDirectory: row.root_directory,
    buildCommand: row.build_command,
    startCommand: row.start_command,
    cpuLimit: row.cpu_limit === null ? null : Number(row.cpu_limit),
    memoryLimitMb: row.memory_limit_mb,
    diskLimitMb: row.disk_limit_mb,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Validates a user-supplied environment map. Returns a clean copy or throws a
// human-readable Error that callers convert into {"error": message}.
export function validateEnvMap(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("environment must be an object of KEY: value pairs.");
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_ENV_KEYS) throw new Error(`A project can have at most ${MAX_ENV_KEYS} environment variables.`);
  const clean: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!ENV_KEY_PATTERN.test(key)) {
      throw new Error("Environment variable names must use letters, numbers and underscores, and cannot start with a number.");
    }
    if (typeof value !== "string") throw new Error(`Environment variable ${key} must be a string.`);
    if (Buffer.byteLength(value, "utf8") > MAX_ENV_VALUE_BYTES) {
      throw new Error(`Environment variable ${key} exceeds the 8 KB value limit.`);
    }
    clean[key] = value;
  }
  return clean;
}

export function validateEnvKeyList(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error("delete must be an array of variable names.");
  const keys: string[] = [];
  for (const key of input) {
    if (typeof key !== "string" || !ENV_KEY_PATTERN.test(key)) throw new Error("Invalid environment variable name in delete list.");
    keys.push(key);
  }
  return keys;
}

export async function listEnvKeys(projectId: string): Promise<{ key: string; updatedAt: Date }[]> {
  const result = await query<{ key: string; updated_at: Date }>(
    "select key, updated_at from env_vars where project_id = $1 order by key",
    [projectId],
  );
  return result.rows.map((row) => ({ key: row.key, updatedAt: row.updated_at }));
}

export async function loadEnvForProject(projectId: string): Promise<Record<string, string>> {
  const result = await query<{ key: string; value_enc: string }>(
    "select key, value_enc from env_vars where project_id = $1 order by key",
    [projectId],
  );
  const out: Record<string, string> = {};
  for (const row of result.rows) {
    out[row.key] = decryptSecret(row.value_enc, `env:${projectId}`);
  }
  return out;
}

// Full replace inside one transaction; caller passes the complete final map.
export async function replaceEnvVars(projectId: string, environment: Record<string, string>) {
  await withTransaction(async (client) => {
    const keys = Object.keys(environment);
    await client.query("delete from env_vars where project_id = $1 and not (key = any($2::text[]))", [projectId, keys]);
    for (const key of keys) {
      await client.query(
        `insert into env_vars (project_id, key, value_enc, created_at, updated_at)
         values ($1, $2, $3, now(), now())
         on conflict (project_id, key) do update set value_enc = excluded.value_enc, updated_at = now()`,
        [projectId, key, encryptSecret(environment[key], `env:${projectId}`)],
      );
    }
  });
}
