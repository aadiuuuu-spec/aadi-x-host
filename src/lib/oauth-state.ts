import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const OAUTH_STATE_COOKIE = "aadi_host_oauth_state";
export const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60;

export function oauthStateCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/github/callback",
    maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
  };
}

export function createOAuthState(secret: string): { state: string; nonce: string } {
  const nonce = randomBytes(24).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      nonce,
      issuedAt: Date.now(),
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return { state: `${payload}.${signature}`, nonce };
}

export function verifyOAuthState(state: string | null, secret: string): { ok: true; nonce: string } | { ok: false } {
  if (!state || state.length > 2048) return { ok: false };
  const separator = state.lastIndexOf(".");
  if (separator <= 0) return { ok: false };
  const payload = state.slice(0, separator);
  const supplied = state.slice(separator + 1);
  const expected = createHmac("sha256", secret).update(payload).digest();
  let decoded: Buffer;
  try {
    decoded = Buffer.from(supplied, "base64url");
  } catch {
    return { ok: false };
  }
  if (decoded.length !== expected.length || !timingSafeEqual(decoded, expected)) return { ok: false };
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      nonce?: unknown;
      issuedAt?: unknown;
    };
    if (
      typeof data.nonce !== "string" ||
      data.nonce.length < 20 ||
      typeof data.issuedAt !== "number" ||
      data.issuedAt > Date.now() + 60_000 ||
      Date.now() - data.issuedAt > OAUTH_STATE_MAX_AGE_SECONDS * 1000
    ) {
      return { ok: false };
    }
    return { ok: true, nonce: data.nonce };
  } catch {
    return { ok: false };
  }
}

// Constant-time comparison between the browser nonce cookie and the nonce
// carried inside the signed state parameter.
export function oauthNonceMatches(cookieValue: string | null | undefined, nonce: string): boolean {
  if (!cookieValue || typeof cookieValue !== "string") return false;
  const a = Buffer.from(cookieValue, "utf8");
  const b = Buffer.from(nonce, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}
