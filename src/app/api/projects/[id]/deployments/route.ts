import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { audit, getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import { recordDeployment, runtimeDeploymentId } from "@/lib/deployments";
import { effectiveLimits, loadEnvForProject } from "@/lib/projects";
import { ownedProject } from "@/lib/ownership";
import { callRuntime, hostedRuntimeEnabled, runtimeConfig, runtimeErrorResponse } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Context = { params: Promise<{ id: string }> };

const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function readAppId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const app = record.app && typeof record.app === "object" ? (record.app as Record<string, unknown>) : record;
  const id = app.id ?? record.appId;
  return typeof id === "string" && id.length > 0 ? id : null;
}

// Single orchestration entry point for "deploy this project":
//   1. create the runtime app once (env + resources + GitHub token), or
//      patch settings + push env when the app already exists
//   2. queue a deployment
//   3. persist the deployment -> project mapping for tenant checks
export async function POST(request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!hostedRuntimeEnabled()) return jsonError("Hosting is not enabled yet.", 503);
  if (!runtimeConfig()) return jsonError("Hosting backend is not configured yet.", 503);

  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const headerKey = request.headers.get("idempotency-key");
  const idempotencyKey = headerKey && IDEMPOTENCY_PATTERN.test(headerKey) ? headerKey : randomUUID();
  const githubToken = (await getGitHubToken(user.id)) ?? undefined;

  if (!githubToken && project.is_private) return jsonError("Connect GitHub first.", 401);

  const environment = await loadEnvForProject(project.id);
  const settings = {
    rootDirectory: project.root_directory,
    buildCommand: project.build_command,
    startCommand: project.start_command,
    runtime: project.runtime,
  };

  let appId = project.runtime_app_id;
  if (!appId) {
    const limits = await effectiveLimits(project, user.plan);
    const created = await callRuntime({
      method: "POST",
      path: "apps",
      tenantId: user.id,
      idempotencyKey,
      githubToken,
      body: {
        name: project.name,
        source: { type: "github", repository: project.repo_full_name, branch: project.default_branch },
        runtime: project.runtime,
        rootDirectory: project.root_directory,
        buildCommand: project.build_command,
        startCommand: project.start_command,
        resources: { cpu: limits.cpu, memoryMb: limits.memoryMb, diskMb: limits.diskMb },
        environment,
      },
    });
    if (!created.ok) return runtimeErrorResponse(created, "Could not create the application on the hosting backend.");
    const createdId = readAppId(created.json);
    if (!createdId) return jsonError("The hosting backend did not return an application id.", 502);
    appId = createdId;
    await query("update projects set runtime_app_id = $1, updated_at = now() where id = $2 and owner_id = $3", [
      appId,
      project.id,
      user.id,
    ]);
    await audit(user.id, "project.app.created", "project", project.id, { runtimeAppId: appId });
  } else {
    // Settings only — environment always travels through the dedicated endpoint.
    const patched = await callRuntime({
      method: "PATCH",
      path: `apps/${encodeURIComponent(appId)}`,
      tenantId: user.id,
      body: settings,
    });
    if (!patched.ok) return runtimeErrorResponse(patched, "Could not update the application settings.");
    const pushedEnv = await callRuntime({
      method: "PUT",
      path: `apps/${encodeURIComponent(appId)}/env`,
      tenantId: user.id,
      body: { environment },
    });
    if (!pushedEnv.ok) return runtimeErrorResponse(pushedEnv, "Could not update the application variables.");
  }

  const deployed = await callRuntime({
    method: "POST",
    path: `apps/${encodeURIComponent(appId)}/deployments`,
    tenantId: user.id,
    idempotencyKey,
    githubToken,
    body: body && typeof body.commit === "string" && body.commit ? { commit: body.commit } : {},
  });
  if (!deployed.ok) return runtimeErrorResponse(deployed, "The hosting backend could not queue the deployment.");

  const deploymentId = runtimeDeploymentId(deployed.json);
  if (!deploymentId) return jsonError("The hosting backend did not return a deployment id.", 502);

  const row = await recordDeployment(project.id, deploymentId, deployed.json);
  if (!row) {
    return jsonError("The hosting backend returned a deployment id that belongs to another project.", 502);
  }
  await audit(user.id, "project.deployment.queued", "deployment", row.id, {
    projectId: project.id,
    runtimeDeploymentId: deploymentId,
  });

  return NextResponse.json(
    {
      deployment: {
        id: row.runtime_deployment_id,
        status: row.status,
        createdAt: row.created_at,
      },
    },
    { status: 202 },
  );
}

type ProjectDeploymentRow = {
  runtime_deployment_id: string;
  status: string;
  url: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
};

export async function GET(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  const rows = await query<ProjectDeploymentRow>(
    `select runtime_deployment_id, status, url, error, created_at, updated_at
       from deployments
      where project_id = $1
      order by created_at desc
      limit 50`,
    [project.id],
  );

  return NextResponse.json({
    deployments: rows.rows.map((row) => ({
      id: row.runtime_deployment_id,
      status: row.status,
      url: row.url,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
}
