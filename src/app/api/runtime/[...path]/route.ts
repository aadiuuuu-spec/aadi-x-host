import { NextRequest, NextResponse } from "next/server";
import { audit, getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError, messageOf } from "@/lib/errors";
import { isRuntimeDeploymentId, recordDeployment, runtimeDeploymentId, syncDeployment } from "@/lib/deployments";
import { loadEnvForProject, replaceEnvVars, validateEnvMap } from "@/lib/projects";
import { ownedAppIds, ownedDeployment, ownedProjectByApp } from "@/lib/ownership";
import {
  callRuntime,
  hostedRuntimeEnabled,
  isPlainObject,
  runtimeConfig,
  runtimeErrorResponse,
  scrubLogsPayload,
  scrubSecrets,
  scrubSecretsInText,
} from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Context = { params: Promise<{ path: string[] }> };
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PATCH_SETTINGS = ["rootDirectory", "buildCommand", "startCommand", "runtime"] as const;
const RESOURCE_FIELDS: Record<string, true> = {
  resources: true,
  cpu: true,
  cpulimit: true,
  cpu_limit: true,
  memory: true,
  memorymb: true,
  memorylimit: true,
  memorylimitmb: true,
  memory_limit_mb: true,
  disk: true,
  diskmb: true,
  disklimit: true,
  disklimitmb: true,
  disk_limit_mb: true,
  storage: true,
  ram: true,
  plan: true,
  plans: true,
  limit: true,
  limits: true,
  quota: true,
  quotas: true,
};

function allowed(method: string, parts: string[]) {
  const p = parts.join("/");
  if (p === "health" || p === "capabilities") return method === "GET";
  if (p === "apps") return method === "GET";
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)) return ["GET", "PATCH", "DELETE"].includes(method);
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/deployments$/.test(p)) return ["GET", "POST"].includes(method);
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/(start|stop|restart)$/.test(p)) return method === "POST";
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/(logs|metrics|domains|env)$/.test(p)) {
    if (p.endsWith("/env")) return ["GET", "PUT"].includes(method);
    if (p.endsWith("/domains")) return ["GET", "POST"].includes(method);
    return method === "GET";
  }
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/domains\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)) return method === "DELETE";
  if (/^deployments\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)) return method === "GET";
  if (/^deployments\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/logs$/.test(p)) return method === "GET";
  return false;
}

async function proxy(request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!hostedRuntimeEnabled()) return jsonError("Hosting is not enabled yet.", 503);
  if (!runtimeConfig()) return jsonError("Hosting backend is not configured yet.", 503);

  const { path = [] } = await context.params;
  if (!path.length || path.some((part) => !ID.test(part))) {
    return jsonError("Unsupported runtime API operation.", 404);
  }
  const joined = path.join("/");
  const method = request.method;

  if (joined === "apps" && method === "POST") {
    return jsonError("Applications are created through your project's deploy endpoint.", 400);
  }
  if (!allowed(method, path)) return jsonError("Unsupported runtime API operation.", 404);

  // Tenant enforcement layer 1: the resource must belong to the session user.
  const appId = path[0] === "apps" && path.length >= 2 ? path[1] : null;
  const depId = path[0] === "deployments" ? path[1] : null;
  const project = appId ? await ownedProjectByApp(user.id, appId) : null;
  if (appId && !project) return jsonError("Application not found.", 404);
  const deployment = depId ? await ownedDeployment(user.id, depId) : null;
  if (depId && !deployment) return jsonError("Deployment not found.", 404);

  let bodyJson: unknown;
  if (["POST", "PATCH", "PUT"].includes(method)) {
    const raw = await request.text();
    if (raw.length > 1024 * 1024) return jsonError("Runtime request body exceeds 1 MB.", 413);
    if (raw.length > 0) {
      try {
        bodyJson = JSON.parse(raw);
      } catch {
        return jsonError("Request body must be valid JSON.", 400);
      }
    } else {
      bodyJson = {};
    }
    if (isPlainObject(bodyJson)) {
      const plain: Record<string, unknown> = bodyJson;
      // Environment values are never accepted through PATCH or app creation.
      if (method === "PATCH") delete plain.environment;
      if (method === "PATCH" && /^apps\/[^/]+$/.test(joined)) {
        const keys = Object.keys(plain);
        if (keys.some((key) => RESOURCE_FIELDS[key.toLowerCase()])) {
          return jsonError("Resource limits cannot be changed through the runtime API.", 400);
        }
        const sanitized: Record<string, unknown> = {};
        for (const key of PATCH_SETTINGS) {
          if (key in plain) sanitized[key] = plain[key];
        }
        bodyJson = sanitized;
      }
      // Deployment bodies only accept an optional commit sha.
      if (method === "POST" && /^apps\/[^/]+\/deployments$/.test(joined)) {
        const commit = plain.commit;
        bodyJson = typeof commit === "string" && commit.length <= 200 ? { commit } : {};
      }
    }
  }

  let envReplacement: Record<string, string> | null = null;
  if (method === "PUT" && /^apps\/[^/]+\/env$/.test(joined)) {
    const candidate = isPlainObject(bodyJson) ? bodyJson.environment : undefined;
    try {
      envReplacement = validateEnvMap(candidate);
    } catch (error) {
      return jsonError(messageOf(error, "Invalid environment variables."), 400);
    }
    bodyJson = { environment: envReplacement };
  }

  // Private repos need the user's clone token only on the deploy call. The
  // runtime must never log or persist it.
  let githubToken: string | undefined;
  if (method === "POST" && /^apps\/[^/]+\/deployments$/.test(joined)) {
    githubToken = (await getGitHubToken(user.id)) ?? undefined;
  }

  const rawKey = request.headers.get("idempotency-key");
  const idempotencyKey = method === "POST" && rawKey && /^[A-Za-z0-9._:-]{8,128}$/.test(rawKey) ? rawKey : undefined;

  const result = await callRuntime({
    method,
    path: path.map(encodeURIComponent).join("/"),
    tenantId: user.id,
    body: ["POST", "PATCH", "PUT"].includes(method) ? bodyJson : undefined,
    query: request.nextUrl.searchParams,
    idempotencyKey,
    githubToken,
  });

  if (joined === "health") {
    if (!result.ok) return runtimeErrorResponse(result, "Hosting backend is not healthy.");
    const payload = isPlainObject(result.json) ? result.json : null;
    if (!payload || payload.ok !== true) return jsonError("Hosting backend is not healthy yet.", 503);
    return NextResponse.json(
      {
        ok: true,
        service: typeof payload.service === "string" ? payload.service : "aadi-x-runtime",
        version: typeof payload.version === "string" ? payload.version : "v1",
        time: typeof payload.time === "string" ? payload.time : new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!result.ok) return runtimeErrorResponse(result, "Hosting request failed.");

  if (result.json === null && result.text) {
    return new NextResponse(scrubSecretsInText(result.text), {
      status: result.status,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  let payload: unknown = scrubSecrets(result.json);

  // Log lines are a second redaction pass on top of the runtime's own scrubbing.
  if (joined.endsWith("/logs")) {
    const projectId = project?.id ?? deployment?.project_id;
    let secrets: string[] = [];
    if (projectId) {
      try {
        secrets = Object.values(await loadEnvForProject(projectId));
      } catch {
        secrets = [];
      }
    }
    payload = scrubLogsPayload(payload, secrets);
  }

  // Tenant enforcement layer 2: list responses are filtered to owned apps.
  if (joined === "apps" && method === "GET") {
    const ownedIds = new Set(await ownedAppIds(user.id));
    const list = isPlainObject(payload) && Array.isArray(payload.apps) ? payload.apps : [];
    const filtered = list.filter(
      (entry) => isPlainObject(entry) && typeof entry.id === "string" && ownedIds.has(entry.id),
    );
    payload = { ...(isPlainObject(payload) ? payload : {}), apps: filtered };
  }

  // Backfill deployment rows so /deployments/{id} ownership checks always resolve.
  // Entries with invalid ids or ids already linked to another project are dropped.
  if (appId && project && method === "GET" && /\/deployments$/.test(joined) && isPlainObject(payload)) {
    const listed = Array.isArray(payload.deployments) ? payload.deployments.slice(0, 100) : [];
    const candidateIds = listed
      .map((entry) => (isPlainObject(entry) && isRuntimeDeploymentId(entry.id) ? entry.id : null))
      .filter((id): id is string => Boolean(id));
    const claims = new Map<string, string>();
    if (candidateIds.length > 0) {
      const existing = await query<{ runtime_deployment_id: string; project_id: string }>(
        "select runtime_deployment_id, project_id from deployments where runtime_deployment_id = any($1::text[])",
        [candidateIds],
      );
      for (const row of existing.rows) claims.set(row.runtime_deployment_id, row.project_id);
    }
    const kept: unknown[] = [];
    for (const entry of listed) {
      if (!isPlainObject(entry) || !isRuntimeDeploymentId(entry.id)) continue;
      const ownerProjectId = claims.get(entry.id);
      if (ownerProjectId && ownerProjectId !== project.id) continue;
      kept.push(entry);
      await recordDeployment(project.id, entry.id, { deployment: entry }).catch(() => null);
    }
    payload = { ...payload, deployments: kept };
  }

  if (appId && project && method === "POST" && /^apps\/[^/]+\/deployments$/.test(joined)) {
    const newDeploymentId = runtimeDeploymentId(payload);
    if (!newDeploymentId) {
      return jsonError("The hosting backend did not return a valid deployment id.", 502);
    }
    const row = await recordDeployment(project.id, newDeploymentId, payload);
    if (!row) {
      return jsonError("The hosting backend returned a deployment id that belongs to another project.", 502);
    }
    await audit(user.id, "project.deployment.queued", "deployment", row.id, {
      projectId: project.id,
      runtimeDeploymentId: newDeploymentId,
    });
  }

  if (depId && method === "GET" && /^deployments\/[^/]+$/.test(joined)) {
    await syncDeployment(depId, payload).catch(() => null);
  }

  if (appId && project && method === "DELETE" && joined === `apps/${appId}`) {
    await query("update projects set runtime_app_id = null, updated_at = now() where id = $1 and owner_id = $2", [
      project.id,
      user.id,
    ]);
    await query("delete from deployments where project_id = $1", [project.id]);
    await audit(user.id, "project.app.deleted", "project", project.id, { runtimeAppId: appId });
  }

  if (appId && project && method === "POST" && /\/(start|stop|restart)$/.test(joined)) {
    await audit(user.id, "project.app.action", "project", project.id, {
      runtimeAppId: appId,
      action: path[2],
    });
  }

  // Keep the database in sync when variables are written straight to the runtime.
  if (envReplacement && project) {
    await replaceEnvVars(project.id, envReplacement);
    await audit(user.id, "project.env.updated", "project", project.id, {
      keys: Object.keys(envReplacement).sort(),
    });
  }

  if (result.status === 204 || payload === null || payload === undefined) {
    return new NextResponse(null, { status: result.status, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(payload, { status: result.status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: NextRequest, context: Context) {
  return proxy(request, context);
}
export async function POST(request: NextRequest, context: Context) {
  return proxy(request, context);
}
export async function PATCH(request: NextRequest, context: Context) {
  return proxy(request, context);
}
export async function PUT(request: NextRequest, context: Context) {
  return proxy(request, context);
}
export async function DELETE(request: NextRequest, context: Context) {
  return proxy(request, context);
}
