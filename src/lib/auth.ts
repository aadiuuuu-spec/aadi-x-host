import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createHash, randomBytes } from "node:crypto";
import { seal, unseal, sessionCookieName, sessionCookieOptions, SESSION_DAYS } from "@/lib/session";
import { databaseConfigured, query, withTransaction } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { jsonError } from "@/lib/errors";

export type SessionUser = {
  id: string;
  githubId: string;
  login: string;
  displayName: string | null;
  avatarUrl: string | null;
  role: "user" | "admin";
  plan: string;
};

type SessionPayload = { v: 2; sid: string; uid: string; login: string; exp: number };

type UserRow = {
  id: string;
  github_id: string;
  login: string;
  display_name: string | null;
  avatar_url: string | null;
  role: "user" | "admin";
  plan: string;
};

function hashSid(sid: string) {
  return createHash("sha256").update(sid).digest("hex");
}

// Multi-user auth is the single code path. Set MULTI_USER_AUTH=false only to
// take the dashboard offline while migrating; it defaults to enabled.
export function multiUserAuthEnabled(): boolean {
  return process.env.MULTI_USER_AUTH !== "false";
}

function toSessionUser(row: UserRow): SessionUser {
  return {
    id: row.id,
    githubId: String(row.github_id),
    login: row.login,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    role: row.role,
    plan: row.plan,
  };
}

export async function createSession(userId: string, userAgent?: string | null) {
  const sid = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await query(
    `insert into sessions (id_hash, user_id, expires_at, last_seen_at, user_agent)
     values ($1, $2, $3, now(), $4)`,
    [hashSid(sid), userId, expiresAt.toISOString(), (userAgent || "").slice(0, 400) || null],
  );
  return { sid, expiresAt };
}

export function sealSessionCookie(sid: string, user: { id: string; login: string }, expiresAt: Date): string {
  const payload: SessionPayload = { v: 2, sid, uid: user.id, login: user.login, exp: expiresAt.getTime() };
  return seal(payload);
}

async function readCookiePayload(): Promise<Partial<SessionPayload> | null> {
  const jar = await cookies();
  const raw = jar.get(sessionCookieName)?.value;
  if (!raw) return null;
  const payload = unseal(raw);
  if (!payload || typeof payload !== "object") return null;
  return payload as Partial<SessionPayload>;
}

// Returns the raw session id from the cookie (used only for logout).
export async function readSessionSid(): Promise<string | null> {
  const payload = await readCookiePayload();
  return payload?.v === 2 && typeof payload.sid === "string" ? payload.sid : null;
}

export async function getSessionUser(): Promise<SessionUser | null> {
  if (!multiUserAuthEnabled() || !databaseConfigured()) return null;
  const payload = await readCookiePayload();
  if (!payload || payload.v !== 2 || typeof payload.sid !== "string") return null;
  if (typeof payload.exp !== "number" || payload.exp <= Date.now()) return null;
  try {
    const result = await query<UserRow>(
      `select u.id, u.github_id, u.login, u.display_name, u.avatar_url, u.role, u.plan
         from sessions s
         join users u on u.id = s.user_id
        where s.id_hash = $1 and s.revoked_at is null and s.expires_at > now()
        limit 1`,
      [hashSid(payload.sid)],
    );
    if (result.rowCount === 0) return null;
    // Throttled last-seen touch (at most once every 5 minutes per session).
    void query(
      `update sessions set last_seen_at = now()
        where id_hash = $1 and (last_seen_at is null or last_seen_at < now() - interval '5 minutes')`,
      [hashSid(payload.sid)],
    ).catch(() => {});
    return toSessionUser(result.rows[0]);
  } catch {
    return null;
  }
}

export async function requireUser(): Promise<SessionUser | NextResponse> {
  if (!multiUserAuthEnabled()) return jsonError("Multi-user authentication is not enabled yet.", 503);
  if (!databaseConfigured()) return jsonError("The database is not configured yet.", 503);
  const user = await getSessionUser();
  if (!user) return jsonError("Sign in to continue.", 401);
  return user;
}

export function isApiError(value: SessionUser | NextResponse): value is NextResponse {
  return value instanceof NextResponse;
}

export async function destroySession(sid: string) {
  await query("update sessions set revoked_at = now() where id_hash = $1 and revoked_at is null", [hashSid(sid)]);
}

export type GitHubProfile = {
  id: number;
  login: string;
  name?: string | null;
  avatar_url?: string | null;
};

export async function upsertUserFromGitHub(profile: GitHubProfile): Promise<UserRow> {
  const bootstrap = process.env.BOOTSTRAP_ADMIN_LOGIN?.trim().toLowerCase();
  const isBootstrap = Boolean(bootstrap) && profile.login.toLowerCase() === bootstrap;
  return withTransaction(async (client) => {
    // Logins can be renamed and reused; move a previous owner off the name so
    // the unique lower(login) index cannot block a legitimate sign-in.
    await client.query(
      "update users set login = login || '~' || github_id where lower(login) = lower($1) and github_id <> $2",
      [profile.login, profile.id],
    );
    const result = await client.query<UserRow>(
      `insert into users (github_id, login, display_name, avatar_url, role, last_login_at)
       values ($1, $2, $3, $4, $5, now())
       on conflict (github_id) do update set
         login = excluded.login,
         display_name = coalesce(excluded.display_name, users.display_name),
         avatar_url = excluded.avatar_url,
         role = case when users.role = 'admin' or excluded.role = 'admin' then 'admin' else users.role end,
         updated_at = now(),
         last_login_at = now()
       returning id, github_id, login, display_name, avatar_url, role, plan`,
      [profile.id, profile.login, profile.name ?? null, profile.avatar_url ?? null, isBootstrap ? "admin" : "user"],
    );
    return result.rows[0];
  });
}

export async function setGitHubToken(userId: string, token: string, scopes?: string | null) {
  await query(
    `insert into github_connections (user_id, access_token_enc, scopes, connected_at, updated_at)
     values ($1, $2, $3, now(), now())
     on conflict (user_id) do update set
       access_token_enc = excluded.access_token_enc,
       scopes = excluded.scopes,
       updated_at = now()`,
    [userId, encryptSecret(token, `github_token:${userId}`), scopes ?? null],
  );
}

export async function getGitHubToken(userId: string): Promise<string | null> {
  try {
    const result = await query<{ access_token_enc: string }>(
      "select access_token_enc from github_connections where user_id = $1",
      [userId],
    );
    if (result.rowCount === 0) return null;
    return decryptSecret(result.rows[0].access_token_enc, `github_token:${userId}`);
  } catch {
    return null;
  }
}

export async function githubConnected(userId: string): Promise<boolean> {
  const result = await query("select 1 from github_connections where user_id = $1", [userId]);
  return (result.rowCount ?? 0) > 0;
}

export async function deleteGitHubConnection(userId: string) {
  await query("delete from github_connections where user_id = $1", [userId]);
}

// Audit trail: never pass secret values in `meta`.
export async function audit(
  userId: string | null,
  action: string,
  resourceType: string,
  resourceId?: string | null,
  meta: Record<string, unknown> = {},
) {
  try {
    await query(
      "insert into audit_events (user_id, action, resource_type, resource_id, meta) values ($1, $2, $3, $4, $5::jsonb)",
      [userId, action, resourceType, resourceId ?? null, JSON.stringify(meta)],
    );
  } catch {
    // Auditing must never break a request.
  }
}

export function sessionCookieSettings() {
  return sessionCookieOptions();
}

export const sessionCookie = { name: sessionCookieName, options: sessionCookieOptions };
