import { query } from "@/lib/db";
import type { DeploymentRow } from "@/lib/ownership";

type RuntimeDeploymentShape = {
  id?: unknown;
  status?: unknown;
  url?: unknown;
  createdAt?: unknown;
  error?: unknown;
};

function readDeploymentPayload(payload: unknown): RuntimeDeploymentShape {
  if (!payload || typeof payload !== "object") return {};
  const outer = payload as { deployment?: unknown };
  const inner = outer.deployment && typeof outer.deployment === "object" ? outer.deployment : payload;
  return inner as RuntimeDeploymentShape;
}

export function runtimeDeploymentId(payload: unknown): string | null {
  const shape = readDeploymentPayload(payload);
  return typeof shape.id === "string" && shape.id.length > 0 ? shape.id : null;
}

// Records (or refreshes) the runtime deployment -> project mapping used for
// ownership checks on /deployments/{id} and /deployments/{id}/logs.
export async function recordDeployment(
  projectId: string,
  deploymentId: string,
  payload: unknown,
): Promise<DeploymentRow> {
  const shape = readDeploymentPayload(payload);
  const status = typeof shape.status === "string" && shape.status ? shape.status : "queued";
  const url = typeof shape.url === "string" && shape.url ? shape.url : null;
  const errorMessage = typeof shape.error === "string" && shape.error ? shape.error.slice(0, 2000) : null;
  const result = await query<DeploymentRow>(
    `insert into deployments (project_id, runtime_deployment_id, status, url, error, created_at, updated_at)
     values ($1, $2, $3, $4, $5, now(), now())
     on conflict (runtime_deployment_id) do update set
       status = excluded.status,
       url = coalesce(excluded.url, deployments.url),
       error = excluded.error,
       updated_at = now()
     returning *`,
    [projectId, deploymentId, status, url, errorMessage],
  );
  return result.rows[0];
}

export async function syncDeployment(deploymentId: string, payload: unknown) {
  const shape = readDeploymentPayload(payload);
  if (typeof shape.status !== "string" || !shape.status) return;
  const url = typeof shape.url === "string" && shape.url ? shape.url : null;
  const errorMessage = typeof shape.error === "string" && shape.error ? shape.error.slice(0, 2000) : null;
  await query(
    `update deployments set status = $2, url = coalesce($3, url), error = $4, updated_at = now()
      where runtime_deployment_id = $1`,
    [deploymentId, shape.status, url, errorMessage],
  );
}
