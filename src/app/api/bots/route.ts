import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import {
  BOT_TOKEN_PATTERN,
  botPanelAllowed,
  botSlots,
  encryptBotToken,
  ownedBots,
  parseBotSource,
  serializeBot,
  type BotRow,
} from "@/lib/bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BOT_COLUMNS = `id, owner_id, name, purpose, source_type, repo_url, source_zip_name,
  source_zip_size, bot_token_enc, status, status_note, deployed_at, created_at, updated_at`;

export async function GET() {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!botPanelAllowed(user)) return jsonError("The bot hosting panel is not enabled for this account.", 403);

  const rows = await ownedBots(user.id);
  const max = botSlots();
  return NextResponse.json({
    bots: rows.map(serializeBot),
    slots: { used: rows.length, max, free: Math.max(0, max - rows.length) },
  });
}

export async function POST(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!botPanelAllowed(user)) return jsonError("The bot hosting panel is not enabled for this account.", 403);

  const form = await request.formData().catch(() => null);
  if (!form) return jsonError("Send the bot details as form data.", 400);

  const name = String(form.get("name") || "").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!name) return jsonError("Give the bot a name (up to 60 characters).", 400);

  const purpose = String(form.get("purpose") || "").trim().slice(0, 300);
  const token = String(form.get("token") || "").trim();
  if (!BOT_TOKEN_PATTERN.test(token)) {
    return jsonError("That does not look like a Telegram bot token (123456:ABC…).", 400);
  }

  const zipEntry = form.get("zip");
  const zip = zipEntry && typeof zipEntry === "object" && "arrayBuffer" in zipEntry && zipEntry.size > 0
    ? Buffer.from(await zipEntry.arrayBuffer())
    : null;
  const source = parseBotSource({
    repoUrl: String(form.get("repoUrl") || ""),
    zip,
    zipName: zipEntry && typeof zipEntry === "object" && "name" in zipEntry ? String(zipEntry.name) : "",
  });
  if (typeof source === "string") return jsonError(source, 400);

  const max = Math.min(3, botSlots());
  const result = await withTransaction(async (client) => {
    // Serialize slot allocation so concurrent requests cannot exceed the global cap.
    await client.query("select pg_advisory_xact_lock(hashtext('aadi-x-host-private-bot-slots'))");
    const used = await client.query<{ count: number }>(
      "select count(*)::int as count from hosted_bots",
    );
    if (used.rows[0].count >= max) {
      return { full: true as const, used: used.rows[0].count };
    }
    const inserted = await client.query<BotRow>(
      `insert into hosted_bots (owner_id, name, purpose, source_type, repo_url, source_zip, source_zip_name, source_zip_size, bot_token_enc)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning ${BOT_COLUMNS}`,
      [
        user.id,
        name,
        purpose,
        source.kind,
        source.kind === "repo" ? source.repoUrl : "",
        source.kind === "zip" ? source.zip : null,
        source.kind === "zip" ? source.zipName : null,
        source.kind === "zip" ? source.zip.length : null,
        encryptBotToken(user.id, token),
      ],
    );
    return { full: false as const, used: used.rows[0].count + 1, bot: inserted.rows[0] };
  });
  if (result.full) {
    return jsonError(`All ${max} bot slots are in use. Remove one before adding another.`, 429);
  }
  const bot = result.bot;
  await audit(user.id, "bot.created", "bot", bot.id, { name, source: source.kind });
  return NextResponse.json(
    { bot: serializeBot(bot), slots: { used: result.used, max, free: Math.max(0, max - result.used) } },
    { status: 201 },
  );
}
