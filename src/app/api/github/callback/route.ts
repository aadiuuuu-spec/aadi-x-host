import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { sessionCookieName, sessionCookieOptions } from "@/lib/session";
import { databaseConfigured } from "@/lib/db";
import { audit, createSession, sealSessionCookie, setGitHubToken, upsertUserFromGitHub } from "@/lib/auth";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function githubOAuthBase() {
  return (process.env.GITHUB_OAUTH_BASE || "https://github.com").replace(/\/+$/, "");
}

function githubApiBase() {
  return (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}

function validState(state: string | null, secret: string): boolean {
  if (!state || state.length > 2048) return false;
  const separator = state.lastIndexOf(".");
  if (separator <= 0) return false;
  const payload = state.slice(0, separator);
  const supplied = state.slice(separator + 1);
  const expected = createHmac("sha256", secret).update(payload).digest();
  let decoded: Buffer;
  try {
    decoded = Buffer.from(supplied, "base64url");
  } catch {
    return false;
  }
  if (decoded.length !== expected.length || !timingSafeEqual(decoded, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { nonce?: string; issuedAt?: number };
    return (
      typeof data.nonce === "string" &&
      data.nonce.length >= 20 &&
      typeof data.issuedAt === "number" &&
      data.issuedAt <= Date.now() + 60_000 &&
      Date.now() - data.issuedAt <= 10 * 60_000
    );
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const authSecret = process.env.AUTH_SECRET;

  if (!authSecret || authSecret.length < 32 || !validState(state, authSecret)) {
    return jsonError(
      "GitHub sign-in expired or its security check failed. Please start again from the dashboard login page.",
      400,
    );
  }
  if (!code) {
    return jsonError("GitHub did not return an authorization code. Start sign-in again.", 400);
  }
  if (!clientId || !clientSecret) {
    return jsonError("GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.", 503);
  }
  if (!databaseConfigured()) {
    return jsonError("The database is not configured yet.", 503);
  }

  try {
    const exchange = await fetch(`${githubOAuthBase()}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      cache: "no-store",
    });
    if (!exchange.ok) {
      return jsonError("GitHub rejected the authorization-code exchange. Try connecting again.", 502);
    }
    const payload = (await exchange.json()) as { access_token?: string; scope?: string; error?: string };
    if (!payload.access_token) {
      return jsonError("GitHub did not return an access token. Check the OAuth app credentials and try again.", 502);
    }

    const profileResponse = await fetch(`${githubApiBase()}/user`, {
      headers: {
        Authorization: `Bearer ${payload.access_token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
    });
    if (!profileResponse.ok) {
      return jsonError("Could not verify the GitHub account. Try connecting again.", 502);
    }
    const profile = (await profileResponse.json()) as {
      id?: number;
      login?: string;
      name?: string | null;
      avatar_url?: string | null;
    };
    if (typeof profile.id !== "number" || typeof profile.login !== "string" || !profile.login) {
      return jsonError("GitHub did not return a usable account profile. Try connecting again.", 502);
    }

    const user = await upsertUserFromGitHub({
      id: profile.id,
      login: profile.login,
      name: profile.name ?? null,
      avatar_url: profile.avatar_url ?? null,
    });
    await setGitHubToken(user.id, payload.access_token, payload.scope ?? null);
    const session = await createSession(user.id, request.headers.get("user-agent"));
    await audit(user.id, "auth.login", "user", user.id, { login: user.login });

    const response = NextResponse.redirect(new URL("/?github=connected", request.url));
    response.cookies.set(
      sessionCookieName,
      sealSessionCookie(session.sid, { id: user.id, login: user.login }, session.expiresAt),
      sessionCookieOptions(),
    );
    return response;
  } catch {
    return jsonError(
      "GitHub sign-in could not be completed because of a network or server error. Try again.",
      502,
    );
  }
}
