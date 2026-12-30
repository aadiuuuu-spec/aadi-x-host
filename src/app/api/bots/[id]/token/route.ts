import { NextRequest, NextResponse } from "next/server";
import { audit, isApiError, requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/errors";
import { botPanelAllowed, decryptBotToken, ownedBot } from "@/lib/bots";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

// POST only: the token is never cached and never returned on list requests.
export async function POST(_request: NextRequest, context: Context) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!botPanelAllowed(user)) return jsonError("The bot hosting panel is not enabled for this account.", 403);

  const { id } = await context.params;
  const bot = await ownedBot(user.id, id);
  if (!bot) return jsonError("Bot not found.", 404);

  try {
    const token = decryptBotToken(user.id, bot);
    await audit(user.id, "bot.token.viewed", "bot", id, {});
    return NextResponse.json({ token }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("The saved token could not be read. Paste the token again to replace it.", 409);
  }
}
