import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import { ownedProject } from "@/lib/ownership";
import { callRuntime, hostedRuntimeEnabled, runtimeConfig, runtimeErrorResponse } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const MAX_DOMAINS_PER_PROJECT = 5;
const HOSTNAME_PATTERN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

type DomainRow = {
  id: string;
  hostname: string;
  status: string;
  created_at: Date;
  verified_at: Date | null;
};

function normalizeHostname(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let value = input.trim().toLowerCase();
  value = value.replace(/^https?:\/\//, "");
  value = value.split("/")[0] || "";
  value = value.split(":")[0] || "";
  value = value.replace(/\.+$/, "");
  if (!HOSTNAME_PATTERN.test(value)) return null;
  return value;
}

export async function GET(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  const rows = await query<DomainRow>(
    `select id, hostname, status, created_at, verified_at
       from domains
      where project_id = $1
      order by created_at desc`,
    [project.id],
  );

  return NextResponse.json({
    domains: rows.rows.map((row) => ({
      id: row.id,
      hostname: row.hostname,
      status: row.status,
      createdAt: row.created_at,
      verifiedAt: row.verified_at,
    })),
  });
}

export async function POST(request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const { id } = await context.params;
  const project = await ownedProject(user.id, id);
  if (!project) return jsonError("Project not found.", 404);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const hostname = normalizeHostname(body?.hostname);
  if (!hostname) return jsonError("Enter a valid hostname, for example app.yourdomain.com.", 400);

  const counted = await query<{ count: number }>("select count(*)::int as count from domains where project_id = $1", [
    project.id,
  ]);
  if ((counted.rows[0]?.count ?? 0) >= MAX_DOMAINS_PER_PROJECT) {
    return jsonError(`A project can have at most ${MAX_DOMAINS_PER_PROJECT} custom domains.`, 429);
  }

  const inserted = await query<DomainRow>(
    `insert into domains (project_id, hostname, status)
     values ($1, $2, 'pending')
     on conflict (hostname) do nothing
     returning id, hostname, status, created_at, verified_at`,
    [project.id, hostname],
  );
  if (!inserted.rowCount) {
    return jsonError("This hostname is already connected to a project.", 409);
  }
  const domain = inserted.rows[0];

  if (hostedRuntimeEnabled() && runtimeConfig() && project.runtime_app_id) {
    const attached = await callRuntime({
      method: "POST",
      path: `apps/${encodeURIComponent(project.runtime_app_id)}/domains`,
      tenantId: user.id,
      body: { hostname },
    });
    if (!attached.ok) {
      await query("delete from domains where id = $1", [domain.id]);
      return runtimeErrorResponse(attached, "Could not attach this domain to the application.");
    }
  }

  await audit(user.id, "domain.added", "domain", domain.id, { projectId: project.id, hostname });
  return NextResponse.json(
    {
      domain: {
        id: domain.id,
        hostname: domain.hostname,
        status: domain.status,
        createdAt: domain.created_at,
        verifiedAt: domain.verified_at,
      },
    },
    { status: 201 },
  );
}
