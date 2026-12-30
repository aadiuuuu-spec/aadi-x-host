import { NextRequest, NextResponse } from "next/server";
import { isApiError, requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/errors";
import { isRuntimeDeploymentId, syncDeployment } from "@/lib/deployments";
import { query } from "@/lib/db";
import {
  callRuntime,
  hostedRuntimeEnabled,
  runtimeConfig,
  scrubLogsPayload,
} from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

function logLines(payload: unknown): string[] | null {
  if (!payload || typeof payload !== "object" || !("logs" in payload)) return null;
  const logs = payload.logs;
  if (!Array.isArray(logs)) return null;
  return logs.map((line) => (typeof line === "string" ? line : JSON.stringify(line)));
}

export async function GET(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const { id } = await context.params;
  if (!isRuntimeDeploymentId(id)) return jsonError("Deployment not found.", 404);

  const owned = await query<{
    id: string;
    project_id: string;
    project_name: string;
    repo_full_name: string;
    owner_plan: string;
    runtime_deployment_id: string;
    status: string;
    url: string | null;
    error: string | null;
    created_at: Date;
    updated_at: Date;
    runtime_app_id: string | null;
  }>(
    `select d.id, d.project_id, p.name as project_name, p.repo_full_name, p.runtime_app_id,
            d.runtime_deployment_id, d.status, d.url, d.error, d.created_at, d.updated_at
       from deployments d
       join projects p on p.id = d.project_id
      where d.runtime_deployment_id = $1 and p.owner_id = $2
      limit 1`,
    [id, user.id],
  );
  if (!owned.rowCount) return jsonError("Deployment not found.", 404);
  let row = owned.rows[0];

  const runtimeReady = hostedRuntimeEnabled() && runtimeConfig() !== null;
  let logs: string[] | null = null;
  let logsUnavailableReason: string | null = null;

  if (runtimeReady) {
    const state = await callRuntime({
      method: "GET",
      path: `deployments/${encodeURIComponent(id)}`,
      tenantId: user.id,
    });
    if (state.ok) {
      await syncDeployment(id, state.json);
      const refreshed = await query<{
        status: string;
        url: string | null;
        error: string | null;
        updated_at: Date;
      }>("select status, url, error, updated_at from deployments where runtime_deployment_id = $1", [id]);
      if (refreshed.rowCount) {
        row = { ...row, ...refreshed.rows[0] };
      }
    }

    const logResult = await callRuntime({
      method: "GET",
      path: `deployments/${encodeURIComponent(id)}/logs`,
      tenantId: user.id,
    });
    if (logResult.ok) {
      const scrubbed = scrubLogsPayload(logResult.json, []);
      logs = logLines(scrubbed) ?? [];
    } else {
      logsUnavailableReason = "Build logs are not available for this deployment yet.";
    }
  } else {
    logsUnavailableReason = "The hosting runtime is not connected yet, so build logs cannot be read.";
  }

  return NextResponse.json({
    deployment: {
      id: row.runtime_deployment_id,
      projectId: row.project_id,
      projectName: row.project_name,
      repoFullName: row.repo_full_name,
      status: row.status,
      url: row.url,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    runtimeConnected: runtimeReady,
    logs,
    logsUnavailableReason,
  });
}
