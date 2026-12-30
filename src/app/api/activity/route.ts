import { NextRequest, NextResponse } from "next/server";
import { isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RESOURCE_TYPES: Record<string, true> = {
  project: true,
  deployment: true,
  domain: true,
  user: true,
  runtime: true,
  bot: true,
};

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;

type ActivityRow = {
  id: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  meta: Record<string, unknown> | null;
  created_at: Date;
};

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const params = request.nextUrl.searchParams;
  const rawLimit = Number(params.get("limit"));
  const rawOffset = Number(params.get("offset"));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.trunc(rawLimit), MAX_LIMIT) : DEFAULT_LIMIT;
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.trunc(rawOffset) : 0;
  const type = (params.get("type") || "").trim().toLowerCase();

  if (type && !RESOURCE_TYPES[type]) {
    return jsonError("Unsupported activity type filter.", 400);
  }

  const where = type ? "user_id = $1 and resource_type = $2" : "user_id = $1";
  const filterParams: unknown[] = type ? [user.id, type] : [user.id];

  const rows = await query<ActivityRow>(
    `select id::text as id, action, resource_type, resource_id, meta, created_at
       from audit_events
      where ${where}
      order by created_at desc, id desc
      limit $${filterParams.length + 1} offset $${filterParams.length + 2}`,
    [...filterParams, limit, offset],
  );

  const counted = await query<{ count: number }>(
    `select count(*)::int as count from audit_events where ${where}`,
    filterParams,
  );

  return NextResponse.json({
    events: rows.rows.map((row) => ({
      id: row.id,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      meta: row.meta || {},
      createdAt: row.created_at,
    })),
    total: counted.rows[0]?.count ?? 0,
    limit,
    offset,
  });
}
