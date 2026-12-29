import type { PoolClient } from "pg";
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

export class QuotaExceededError extends Error {
  readonly status = 429;
  constructor(message: string) {
    super(message);
    this.name = "QuotaExceededError";
  }
}

export async function planLimits(planName: string, client?: PoolClient): Promise<PlanLimits> {
  const sql =
    "select max_apps, max_cpu, max_memory_mb, max_disk_mb, max_concurrent_builds from plans where name = $1";
  const result = client
    ? await client.query<{
        max_apps: number;
        max_cpu: string;
        max_memory_mb: number;
        max_disk_mb: number;
        max_concurrent_builds: number;
      }>(sql, [planName])
    : await query<{
        max_apps: number;
        max_cpu: string;
        max_memory_mb: number;
        max_disk_mb: number;
        max_concurrent_builds: number;
      }>(sql, [planName]);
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
    cpu: Math.min(project.cpu_limit === null ? plan.maxCpu : Number(project.cpu_limit), plan.maxCpu),
    memoryMb: Math.min(project.memory_limit_mb ?? plan.maxMemoryMb, plan.maxMemoryMb),
    diskMb: Math.min(project.disk_limit_mb ?? plan.maxDiskMb, plan.maxDiskMb),
  };
}

export async function remainingProjectSlots(
  userId: string,
  planName: string,
): Promise<{ limits: PlanLimits; used: number; remaining: number }> {
  const limits = await planLimits(planName);
  const result = await query<{ count: number }>("select count(*)::int as count from projects where owner_id = $1", [
    userId,
  ]);
  const used = result.rows[0]?.count ?? 0;
  return { limits, used, remaining: Math.max(0, limits.maxApps - used) };
}

export type NewOwnedProject = {
  userId: string;
  planName: string;
  name: string;
  sourceType: "github" | "zip";
  repoFullName: string;
  repoUrl: string;
  defaultBranch: string;
  isPrivate: boolean;
};

// Creates a project inside a transaction that locks the owning user row so
// concurrent requests cannot exceed the plan's maxApps quota. Returns null
// when the repository is already present (same semantics as before).
export async function createOwnedProject(input: NewOwnedProject): Promise<ProjectRow | null> {
  return withTransaction(async (client) => {
    await client.query("select id from users where id = $1 for update", [input.userId]);
    const limits = await planLimits(input.planName, client);
    const countResult = await client.query<{ count: number }>(
      "select count(*)::int as count from projects where owner_id = $1",
      [input.userId],
    );
    if ((countResult.rows[0]?.count ?? 0) >= limits.maxApps) {
      throw new QuotaExceededError(`Project limit reached for your plan (${limits.maxApps} projects).`);
    }
    const inserted = await client.query<ProjectRow>(
      `insert into projects (owner_id, name, source_type, repo_full_name, repo_url, default_branch, is_private)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (owner_id, repo_full_name) do nothing
       returning id, owner_id, name, source_type, repo_full_name, repo_url, default_branch, is_private,
                 runtime, root_directory, build_command, start_command, cpu_limit, memory_limit_mb,
                 disk_limit_mb, runtime_app_id, created_at, updated_at`,
      [
        input.userId,
        input.name,
        input.sourceType,
        input.repoFullName,
        input.repoUrl,
        input.defaultBranch,
        input.isPrivate,
      ],
    );
    return inserted.rowCount ? inserted.rows[0] : null;
  });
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
