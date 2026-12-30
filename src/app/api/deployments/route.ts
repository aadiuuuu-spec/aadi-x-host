import { NextRequest, NextResponse } from "next/server";
import { isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type DeploymentListRow = {
  id: string;
  project_id: string;
  project_name: string;
  repo_full_name: string;
  runtime_deployment_id: string;
  status: string;
  url: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
};

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const rawLimit = Number(request.nextUrl.searchParams.get("limit"));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.trunc(rawLimit), 100) : 50;

  const rows = await query<DeploymentListRow>(
    `select d.id, d.project_id, p.name as project_name, p.repo_full_name,
            d.runtime_deployment_id, d.status, d.url, d.error, d.created_at, d.updated_at
       from deployments d
       join projects p on p.id = d.project_id
      where p.owner_id = $1
      order by d.created_at desc
      limit $2`,
    [user.id, limit],
  );

  return NextResponse.json({
    deployments: rows.rows.map((row) => ({
      id: row.runtime_deployment_id,
      projectId: row.project_id,
      projectName: row.project_name,
      repoFullName: row.repo_full_name,
      status: row.status,
      url: row.url,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  });
}
