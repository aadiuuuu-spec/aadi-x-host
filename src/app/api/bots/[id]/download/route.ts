import { NextRequest, NextResponse } from "next/server";
import { isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import { botPanelAllowed, ownedBot } from "@/lib/bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!botPanelAllowed(user)) return jsonError("The bot hosting panel is not enabled for this account.", 403);

  const { id } = await context.params;
  const bot = await ownedBot(user.id, id);
  if (!bot) return jsonError("Bot not found.", 404);

  const result = await query<{ source_zip: Buffer | null; source_zip_name: string | null }>(
    "select source_zip, source_zip_name from hosted_bots where id = $1 and owner_id = $2",
    [id, user.id],
  );
  const zip = result.rows[0]?.source_zip;
  if (!zip) return jsonError("This bot has no uploaded ZIP.", 404);
  const filename = result.rows[0]?.source_zip_name || "bot-source.zip";
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
