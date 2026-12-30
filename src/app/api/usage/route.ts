import { NextResponse } from "next/server";
import { isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { planLimits } from "@/lib/projects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const limits = await planLimits(user.plan);

  const projects = await query<{ total: number; deployed: number }>(
    `select count(*)::int as total,
            count(*) filter (where runtime_app_id is not null)::int as deployed
       from projects where owner_id = $1`,
    [user.id],
  );

  const deployments = await query<{ total: number; last30: number }>(
    `select count(*)::int as total,
            count(*) filter (where d.created_at >= now() - interval '30 days')::int as last30
       from deployments d
       join projects p on p.id = d.project_id
      where p.owner_id = $1`,
    [user.id],
  );

  const domains = await query<{ total: number }>(
    `select count(*)::int as total
       from domains d
       join projects p on p.id = d.project_id
      where p.owner_id = $1`,
    [user.id],
  );

  const envVars = await query<{ total: number }>(
    `select count(*)::int as total
       from env_vars e
       join projects p on p.id = e.project_id
      where p.owner_id = $1`,
    [user.id],
  );

  const resourceTotals = await query<{
    cpu: string;
    memory_mb: number;
    disk_mb: number;
  }>(
    `select coalesce(sum(coalesce(p.cpu_limit, $2)), 0)::text as cpu,
            coalesce(sum(coalesce(p.memory_limit_mb, $3)), 0)::int as memory_mb,
            coalesce(sum(coalesce(p.disk_limit_mb, $4)), 0)::int as disk_mb
       from projects p
      where p.owner_id = $1`,
    [user.id, limits.maxCpu, limits.maxMemoryMb, limits.maxDiskMb],
  );

  const requested = resourceTotals.rows[0];

  return NextResponse.json({
    plan: user.plan,
    limits,
    usage: {
      projects: { used: projects.rows[0]?.total ?? 0, limit: limits.maxApps },
      deployments: { total: deployments.rows[0]?.total ?? 0, last30Days: deployments.rows[0]?.last30 ?? 0 },
      domains: { count: domains.rows[0]?.total ?? 0 },
      envVars: { count: envVars.rows[0]?.total ?? 0 },
      resources: {
        cpu: Number(requested?.cpu ?? 0),
        memoryMb: requested?.memory_mb ?? 0,
        diskMb: requested?.disk_mb ?? 0,
      },
    },
  });
}
