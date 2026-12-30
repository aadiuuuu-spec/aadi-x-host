import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import {
  BOT_STATUSES,
  BOT_TOKEN_PATTERN,
  botPanelAllowed,
  encryptBotToken,
  ownedBot,
  serializeBot,
  type BotRow,
  type BotStatus,
} from "@/lib/bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const BOT_COLUMNS = `id, owner_id, name, purpose, source_type, repo_url, source_zip_name,
  source_zip_size, bot_token_enc, status, status_note, deployed_at, created_at, updated_at`;

export async function PATCH(request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!botPanelAllowed(user)) return jsonError("The bot hosting panel is not enabled for this account.", 403);

  const { id } = await context.params;
  const bot = await ownedBot(user.id, id);
  if (!bot) return jsonError("Bot not found.", 404);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonError("Send a JSON object with the fields to update.", 400);
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  const push = (column: string, value: unknown) => {
    sets.push(`${column} = $${params.length + 1}`);
    params.push(value);
  };

  if ("name" in body) {
    const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ").slice(0, 60) : "";
    if (!name) return jsonError("Give the bot a name (up to 60 characters).", 400);
    push("name", name);
  }
  if ("purpose" in body) {
    push("purpose", typeof body.purpose === "string" ? body.purpose.trim().slice(0, 300) : "");
  }
  if ("status" in body) {
    if (typeof body.status !== "string" || !(BOT_STATUSES as readonly string[]).includes(body.status)) {
      return jsonError("Status must be one of: queued, deploying, running, stopped, failed.", 400);
    }
    push("status", body.status as BotStatus);
    if (body.status === "running") sets.push("deployed_at = coalesce(deployed_at, now())");
  }
  if ("statusNote" in body) {
    push("status_note", typeof body.statusNote === "string" ? body.statusNote.trim().slice(0, 500) : "");
  }
  if ("token" in body) {
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!BOT_TOKEN_PATTERN.test(token)) {
      return jsonError("That does not look like a Telegram bot token (123456:ABC…).", 400);
    }
    push("bot_token_enc", encryptBotToken(user.id, token));
  }

  if (sets.length === 0) return jsonError("Nothing to update.", 400);

  params.push(id, user.id);
  const updated = await query<BotRow>(
    `update hosted_bots set ${sets.join(", ")}, updated_at = now()
      where id = $${params.length - 1} and owner_id = $${params.length}
      returning ${BOT_COLUMNS}`,
    params,
  );
  if (!updated.rowCount) return jsonError("Bot not found.", 404);
  await audit(user.id, "bot.updated", "bot", id, {
    fields: Object.keys(body).filter((key) => key !== "token"),
    status: typeof body.status === "string" ? body.status : undefined,
  });
  return NextResponse.json({ bot: serializeBot(updated.rows[0]) });
}

export async function DELETE(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!botPanelAllowed(user)) return jsonError("The bot hosting panel is not enabled for this account.", 403);

  const { id } = await context.params;
  const deleted = await query("delete from hosted_bots where id = $1 and owner_id = $2 returning id, name", [id, user.id]);
  if (!deleted.rowCount) return jsonError("Bot not found.", 404);
  await audit(user.id, "bot.removed", "bot", id, { name: deleted.rows[0].name });
  return NextResponse.json({ ok: true });
}
