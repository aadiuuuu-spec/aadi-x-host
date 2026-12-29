import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import { listEnvKeys, planLimits, serializeProject } from "@/lib/projects";
import { ownedProject } from "@/lib/ownership";
import { callRuntime, runtimeConfig, runtimeErrorResponse } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const RUNTIMES: Record<string, true> = { auto: true, node: true, python: true, static: true };

function cleanPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > 200) return null;
  if (trimmed.split("/").some((part) => part === "..")) return null;
  if (trimmed === "" || trimmed === ".") return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

export async function GET(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);
  const envKeys = (await listEnvKeys(project.id)).map((entry) => entry.key);
  return NextResponse.json({ project: { ...serializeProject(project), envKeys } });
}

export async function PATCH(request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonError("Send a JSON object with the fields to update.", 400);
  }

  const limits = await planLimits(user.plan);
  const updates: Record<string, unknown> = {};
  if ("name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) return jsonError("Project name must be between 1 and 100 characters.", 400);
    updates.name = name;
  }
  if ("runtime" in body) {
    if (typeof body.runtime !== "string" || !RUNTIMES[body.runtime]) {
      return jsonError("Runtime must be one of: auto, node, python, static.", 400);
    }
    updates.runtime = body.runtime;
  }
  if ("rootDirectory" in body) {
    const directory = cleanPath(body.rootDirectory);
    if (directory === null) return jsonError("Root directory must be a safe relative path.", 400);
    updates.root_directory = directory;
  }
  if ("buildCommand" in body) {
    if (typeof body.buildCommand !== "string" || body.buildCommand.length > 500) {
      return jsonError("Build command must be a string under 500 characters.", 400);
    }
    updates.build_command = body.buildCommand.trim();
  }
  if ("startCommand" in body) {
    if (typeof body.startCommand !== "string" || body.startCommand.length > 500) {
      return jsonError("Start command must be a string under 500 characters.", 400);
    }
    updates.start_command = body.startCommand.trim();
  }
  if ("cpuLimit" in body) {
    if (body.cpuLimit === null) updates.cpu_limit = null;
    else if (typeof body.cpuLimit !== "number" || !Number.isFinite(body.cpuLimit) || body.cpuLimit < 0.1 || body.cpuLimit > 4) {
      return jsonError("CPU limit must be between 0.1 and 4 cores.", 400);
    } else if (body.cpuLimit > limits.maxCpu) {
      return jsonError(`CPU limit exceeds your plan maximum of ${limits.maxCpu} cores.`, 429);
    } else updates.cpu_limit = body.cpuLimit;
  }
  if ("memoryLimitMb" in body) {
    if (body.memoryLimitMb === null) updates.memory_limit_mb = null;
    else if (typeof body.memoryLimitMb !== "number" || !Number.isInteger(body.memoryLimitMb) || body.memoryLimitMb < 64 || body.memoryLimitMb > 16384) {
      return jsonError("Memory limit must be between 64 and 16384 MB.", 400);
    } else if (body.memoryLimitMb > limits.maxMemoryMb) {
      return jsonError(`Memory limit exceeds your plan maximum of ${limits.maxMemoryMb} MB.`, 429);
    } else updates.memory_limit_mb = body.memoryLimitMb;
  }
  if ("diskLimitMb" in body) {
    if (body.diskLimitMb === null) updates.disk_limit_mb = null;
    else if (typeof body.diskLimitMb !== "number" || !Number.isInteger(body.diskLimitMb) || body.diskLimitMb < 128 || body.diskLimitMb > 102400) {
      return jsonError("Disk limit must be between 128 and 102400 MB.", 400);
    } else if (body.diskLimitMb > limits.maxDiskMb) {
      return jsonError(`Disk limit exceeds your plan maximum of ${limits.maxDiskMb} MB.`, 429);
    } else updates.disk_limit_mb = body.diskLimitMb;
  }

  const columns = Object.keys(updates);
  if (columns.length === 0) return jsonError("No supported fields were provided.", 400);

  const params: unknown[] = [];
  const assignments = columns.map((column, index) => {
    params.push(updates[column]);
    return `${column} = $${index + 1}`;
  });
  params.push(id, user.id);
  const updated = await query<{ id: string }>(
    `update projects set ${assignments.join(", ")}, updated_at = now()
      where id = $${params.length - 1} and owner_id = $${params.length}
      returning id`,
    params,
  );
  if (!updated.rowCount) return jsonError("Project not found.", 404);

  await audit(user.id, "project.updated", "project", id, { fields: columns });
  const fresh = await ownedProject(user.id, id);
  return NextResponse.json({ ok: true, project: fresh ? serializeProject(fresh) : null });
}

export async function DELETE(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  if (project.runtime_app_id && runtimeConfig()) {
    const result = await callRuntime({
      method: "DELETE",
      path: `apps/${encodeURIComponent(project.runtime_app_id)}`,
      tenantId: user.id,
    });
    if (!result.ok && result.status !== 404) {
      return runtimeErrorResponse(result, "Could not remove the application from the hosting backend. Try again.");
    }
  }

  await query("delete from projects where id = $1 and owner_id = $2", [id, user.id]);
  await audit(user.id, "project.deleted", "project", id, { repo: project.repo_full_name });
  return NextResponse.json({ ok: true });
}
