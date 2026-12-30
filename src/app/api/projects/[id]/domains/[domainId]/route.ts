import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { isUuid, jsonError } from "@/lib/errors";
import { ownedProject } from "@/lib/ownership";
import { callRuntime, hostedRuntimeEnabled, runtimeConfig, runtimeErrorResponse } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; domainId: string }> };

export async function DELETE(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id, domainId } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);
  if (!isUuid(domainId)) return jsonError("Domain not found.", 404);

  const found = await query<{ id: string; hostname: string }>(
    "select id, hostname from domains where id = $1 and project_id = $2 limit 1",
    [domainId, project.id],
  );
  if (!found.rowCount) return jsonError("Domain not found.", 404);
  const domain = found.rows[0];

  if (hostedRuntimeEnabled() && runtimeConfig() && project.runtime_app_id) {
    const detached = await callRuntime({
      method: "DELETE",
      path: `apps/${encodeURIComponent(project.runtime_app_id)}/domains/${encodeURIComponent(domain.hostname)}`,
      tenantId: user.id,
    });
    if (!detached.ok && detached.status !== 404) {
      return runtimeErrorResponse(detached, "Could not remove this domain from the application.");
    }
  }

  await query("delete from domains where id = $1 and project_id = $2", [domain.id, project.id]);
  await audit(user.id, "domain.removed", "domain", domain.id, { projectId: project.id, hostname: domain.hostname });
  return NextResponse.json({ ok: true });
}
