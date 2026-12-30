import { encryptSecret, decryptSecret } from "@/lib/crypto";
import { query } from "@/lib/db";
import { isUuid } from "@/lib/errors";

// Telegram bot hosting queue. Private panel: only the owner logins (and admins)
// can use it. The actual deploy runs on the hosting side; the panel stores the
// request, the source (repo link or ZIP) and the encrypted bot token.

export const BOT_STATUSES = ["queued", "deploying", "running", "stopped", "failed"] as const;
export type BotStatus = (typeof BOT_STATUSES)[number];

export function botSlots(): number {
  const raw = Number(process.env.BOT_SLOTS);
  return Number.isInteger(raw) && raw > 0 && raw <= 20 ? raw : 3;
}

// Default owner is the repo owner; override with BOT_PANEL_OWNERS=login1,login2.
export function botPanelAllowed(user: { login: string; role: string }): boolean {
  if (user.role === "admin") return true;
  const list = (process.env.BOT_PANEL_OWNERS || "aadiuuuu-spec")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(user.login.toLowerCase());
}

export type BotRow = {
  id: string;
  owner_id: string;
  name: string;
  purpose: string;
  source_type: "repo" | "zip" | "none";
  repo_url: string;
  source_zip_name: string | null;
  source_zip_size: number | null;
  bot_token_enc: string;
  status: BotStatus;
  status_note: string;
  deployed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type BotView = {
  id: string;
  name: string;
  purpose: string;
  sourceType: BotRow["source_type"];
  repoUrl: string;
  zipName: string | null;
  zipSize: number | null;
  status: BotStatus;
  statusNote: string;
  tokenHint: string;
  deployedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export function serializeBot(row: BotRow): BotView {
  let hint = "••••";
  try {
    const token = decryptSecret(row.bot_token_enc, `bot_token:${row.owner_id}`);
    hint = `••••${(token.split(":")[1] || token).slice(-4)}`;
  } catch {
    /* keep the placeholder if decryption is unavailable */
  }
  return {
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    sourceType: row.source_type,
    repoUrl: row.repo_url,
    zipName: row.source_zip_name,
    zipSize: row.source_zip_size,
    status: row.status,
    statusNote: row.status_note,
    tokenHint: hint,
    deployedAt: row.deployed_at ? new Date(row.deployed_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

const BOT_COLUMNS = `id, owner_id, name, purpose, source_type, repo_url, source_zip_name,
  source_zip_size, bot_token_enc, status, status_note, deployed_at, created_at, updated_at`;

export async function ownedBot(ownerId: string, botId: string): Promise<BotRow | null> {
  if (!isUuid(botId)) return null;
  const result = await query<BotRow>(
    `select ${BOT_COLUMNS} from hosted_bots where id = $1 and owner_id = $2 limit 1`,
    [botId, ownerId],
  );
  return result.rowCount ? result.rows[0] : null;
}

export async function ownedBots(ownerId: string): Promise<BotRow[]> {
  const result = await query<BotRow>(
    `select ${BOT_COLUMNS} from hosted_bots where owner_id = $1 order by created_at desc`,
    [ownerId],
  );
  return result.rows;
}

export function encryptBotToken(ownerId: string, token: string): string {
  return encryptSecret(token, `bot_token:${ownerId}`);
}

export function decryptBotToken(ownerId: string, row: BotRow): string {
  return decryptSecret(row.bot_token_enc, `bot_token:${ownerId}`);
}

export type BotSource =
  | { kind: "repo"; repoUrl: string }
  | { kind: "zip"; zip: Buffer; zipName: string }
  | { kind: "none" };

export function parseBotSource(input: {
  repoUrl: string;
  zip: Buffer | null;
  zipName: string;
}): BotSource | string {
  const repoUrl = input.repoUrl.trim();
  if (input.zip) {
    if (input.zip.length > 4 * 1024 * 1024) return "The ZIP is larger than 4 MB. Use a repo link instead.";
    if (input.zip.length < 22 || input.zip[0] !== 0x50 || input.zip[1] !== 0x4b) {
      return "That file does not look like a ZIP archive.";
    }
    const name = (input.zipName || "bot-source.zip").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "bot-source.zip";
    return { kind: "zip", zip: input.zip, zipName: name };
  }
  if (repoUrl) {
    if (repoUrl.length > 500) return "Repo link is too long.";
    if (!/^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/[^\s]+$/i.test(repoUrl)) {
      return "Use a full https://github.com/owner/repo link, or upload a ZIP.";
    }
    return { kind: "repo", repoUrl };
  }
  return { kind: "none" };
}

export const BOT_TOKEN_PATTERN = /^\d{5,15}:[A-Za-z0-9_-]{25,}$/;
