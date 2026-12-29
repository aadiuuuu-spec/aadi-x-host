import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { jsonError, messageOf } from "@/lib/errors";
import {
  listEnvKeys,
  loadEnvForProject,
  MAX_ENV_KEYS,
  replaceEnvVars,
  validateEnvKeyList,
  validateEnvMap,
} from "@/lib/projects";
import { ownedProject } from "@/lib/ownership";
import { callRuntime, hostedRuntimeEnabled, isPlainObject, runtimeConfig } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);
  const keys = await listEnvKeys(project.id);
  return NextResponse.json({ keys });
}

// PUT accepts either:
//   {"environment": {...}}            full replace (locked contract shape)
//   {"set": {...}, "delete": [...]}   merge (used by the dashboard so untouched
//                                     masked values are never re-sent)
// Values are encrypted at rest, never echoed in responses and never logged.
export async function PUT(request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  const body = await request.json().catch(() => null);
  if (!isPlainObject(body)) return jsonError("Send a JSON object with environment changes.", 400);

  let finalEnv: Record<string, string>;
  if ("environment" in body) {
    try {
      finalEnv = validateEnvMap(body.environment);
    } catch (error) {
      return jsonError(messageOf(error, "Invalid environment variables."), 400);
    }
  } else if ("set" in body || "delete" in body) {
    let changes: Record<string, string>;
    let removed: string[];
    try {
      changes = body.set === undefined ? {} : validateEnvMap(body.set);
      removed = validateEnvKeyList(body.delete);
    } catch (error) {
      return jsonError(messageOf(error, "Invalid environment variables."), 400);
    }
    const current = await loadEnvForProject(project.id);
    finalEnv = { ...current, ...changes };
    for (const key of removed) delete finalEnv[key];
    if (Object.keys(finalEnv).length > MAX_ENV_KEYS) {
      return jsonError(`A project can have at most ${MAX_ENV_KEYS} environment variables.`, 400);
    }
  } else {
    return jsonError("Send either environment (full replace) or set/delete changes.", 400);
  }

  await replaceEnvVars(project.id, finalEnv);
  const keys = Object.keys(finalEnv).sort();

  if (project.runtime_app_id && hostedRuntimeEnabled() && runtimeConfig()) {
    const pushed = await callRuntime({
      method: "PUT",
      path: `apps/${encodeURIComponent(project.runtime_app_id)}/env`,
      tenantId: user.id,
      body: { environment: finalEnv },
    });
    if (!pushed.ok) {
      return jsonError(
        "Variables were saved, but the hosting backend did not accept them. Try again.",
        pushed.status >= 400 && pushed.status < 500 ? pushed.status : 502,
      );
    }
  }

  await audit(user.id, "project.env.updated", "project", project.id, { keys });
  return NextResponse.json({ ok: true, keys });
}
