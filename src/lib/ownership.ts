import { query } from "@/lib/db";
import { isUuid } from "@/lib/errors";

export type ProjectRow = {
  id: string;
  owner_id: string;
  name: string;
  source_type: "github" | "zip";
  repo_full_name: string;
  repo_url: string;
  default_branch: string;
  is_private: boolean;
  runtime: "auto" | "node" | "python" | "static";
  root_directory: string;
  build_command: string;
  start_command: string;
  cpu_limit: string | null;
  memory_limit_mb: number | null;
  disk_limit_mb: number | null;
  runtime_app_id: string | null;
  created_at: Date;
  updated_at: Date;
  latest_status?: string | null;
};

export type DeploymentRow = {
  id: string;
  project_id: string;
  runtime_deployment_id: string;
  status: string;
  url: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
};

const PROJECT_COLUMNS = `p.id, p.owner_id, p.name, p.source_type, p.repo_full_name, p.repo_url,
  p.default_branch, p.is_private, p.runtime, p.root_directory, p.build_command, p.start_command,
  p.cpu_limit, p.memory_limit_mb, p.disk_limit_mb, p.runtime_app_id, p.created_at, p.updated_at,
  (select d.status from deployments d where d.project_id = p.id order by d.created_at desc limit 1) as latest_status`;

// Every ownership lookup carries owner_id inside the WHERE clause. Callers turn
// a null result into 404; an owner check in JS after the fetch is forbidden.

export async function ownedProject(userId: string, projectId: string): Promise<ProjectRow | null> {
  if (!isUuid(projectId)) return null;
  const result = await query<ProjectRow>(
    `select ${PROJECT_COLUMNS} from projects p where p.id = $1 and p.owner_id = $2 limit 1`,
    [projectId, userId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function ownedProjectByApp(userId: string, runtimeAppId: string): Promise<ProjectRow | null> {
  const result = await query<ProjectRow>(
    `select ${PROJECT_COLUMNS} from projects p where p.runtime_app_id = $1 and p.owner_id = $2 limit 1`,
    [runtimeAppId, userId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function ownedDeployment(
  userId: string,
  runtimeDeploymentId: string,
): Promise<(DeploymentRow & { runtime_app_id: string | null }) | null> {
  const result = await query<DeploymentRow & { runtime_app_id: string | null }>(
    `select d.*, p.runtime_app_id
       from deployments d
       join projects p on p.id = d.project_id
      where d.runtime_deployment_id = $1 and p.owner_id = $2
      limit 1`,
    [runtimeDeploymentId, userId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function ownedProjectByRepo(userId: string, repoFullName: string): Promise<ProjectRow | null> {
  const result = await query<ProjectRow>(
    `select ${PROJECT_COLUMNS} from projects p where lower(p.repo_full_name) = lower($1) and p.owner_id = $2 limit 1`,
    [repoFullName, userId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function ownedProjectRows(userId: string): Promise<ProjectRow[]> {
  const result = await query<ProjectRow>(
    `select ${PROJECT_COLUMNS} from projects p where p.owner_id = $1 order by p.created_at desc`,
    [userId],
  );
  return result.rows;
}

export async function ownedAppIds(userId: string): Promise<string[]> {
  const result = await query<{ runtime_app_id: string | null }>(
    "select runtime_app_id from projects where owner_id = $1 and runtime_app_id is not null",
    [userId],
  );
  return result.rows.map((row) => row.runtime_app_id).filter((id): id is string => Boolean(id));
}
