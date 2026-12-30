import { NextRequest, NextResponse } from "next/server";
import { sessionCookieName, sessionCookieOptions } from "@/lib/session";
import { databaseConfigured } from "@/lib/db";
import { audit, createSession, sealSessionCookie, setGitHubToken, upsertUserFromGitHub } from "@/lib/auth";
import { jsonError } from "@/lib/errors";
import { OAUTH_STATE_COOKIE, oauthStateCookieOptions, verifyOAuthState } from "@/lib/oauth-state";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function githubOAuthBase() {
  return (process.env.GITHUB_OAUTH_BASE || "https://github.com").replace(/\/+$/, "");
}

function githubApiBase() {
  return (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}

function clearStateCookie(response: NextResponse) {
  response.cookies.set(OAUTH_STATE_COOKIE, "", { ...oauthStateCookieOptions(), maxAge: 0 });
  return response;
}

function errorSummary(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/(access_token|client_secret|token|authorization)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .slice(0, 500);
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");
  const oauthErrorDescription = url.searchParams.get("error_description");
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const authSecret = process.env.AUTH_SECRET;

  // The signed, time-limited state is the CSRF proof. Do not depend on a
  // third-party browser retaining the auxiliary nonce cookie.
  const stateResult = authSecret && authSecret.length >= 32
    ? verifyOAuthState(state, authSecret)
    : { ok: false as const };

  if (!stateResult.ok) {
    return clearStateCookie(jsonError(
      "GitHub sign-in expired or its security check failed. Start again from the dashboard login page.",
      400,
    ));
  }
  if (oauthError) {
    const detail = oauthErrorDescription ? `: ${oauthErrorDescription.slice(0, 240)}` : "";
    return clearStateCookie(jsonError(
      `GitHub authorization was not completed (${oauthError})${detail}.`,
      400,
    ));
  }
  if (!code) {
    return clearStateCookie(jsonError(
      "GitHub callback arrived without an authorization code. Check the OAuth App callback URL.",
      400,
    ));
  }
  if (!clientId || !clientSecret) {
    return clearStateCookie(jsonError(
      "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.",
      503,
    ));
  }
  if (!databaseConfigured()) {
    return clearStateCookie(jsonError("The database is not configured yet.", 503));
  }

  let stage = "token_exchange";
  try {
    const exchange = await fetch(`${githubOAuthBase()}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });

    let payload: {
      access_token?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    try {
      payload = await exchange.json() as typeof payload;
    } catch {
      throw new Error(`GitHub token endpoint returned non-JSON (HTTP ${exchange.status})`);
    }
    if (!exchange.ok || payload.error || !payload.access_token) {
      const reason = payload.error_description || payload.error || `HTTP ${exchange.status}`;
      throw new Error(`GitHub token exchange rejected: ${reason}`);
    }

    stage = "github_profile";
    const profileResponse = await fetch(`${githubApiBase()}/user`, {
      headers: {
        Authorization: `Bearer ${payload.access_token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!profileResponse.ok) {
      throw new Error(`GitHub profile request failed (HTTP ${profileResponse.status})`);
    }
    const profile = await profileResponse.json() as {
      id?: number;
      login?: string;
      name?: string | null;
      avatar_url?: string | null;
    };
    if (typeof profile.id !== "number" || typeof profile.login !== "string" || !profile.login) {
      throw new Error("GitHub returned an invalid account profile");
    }
    const ownerLogin = (process.env.PRIVATE_OWNER_LOGIN || "aadiuuuu-spec").trim().toLowerCase();
    if (profile.login.toLowerCase() !== ownerLogin) {
      return clearStateCookie(jsonError("This workspace is private. Sign in with the configured owner GitHub account.", 403));
    }

    stage = "database_user_upsert";
    const user = await upsertUserFromGitHub({
      id: profile.id,
      login: profile.login,
      name: profile.name ?? null,
      avatar_url: profile.avatar_url ?? null,
    });

    stage = "github_token_storage";
    await setGitHubToken(user.id, payload.access_token, payload.scope ?? null);

    stage = "session_creation";
    const session = await createSession(user.id, request.headers.get("user-agent"));

    stage = "audit";
    await audit(user.id, "auth.login", "user", user.id, { login: user.login });

    stage = "session_cookie";
    const response = NextResponse.redirect(new URL("/?github=connected", request.url));
    response.cookies.set(
      sessionCookieName,
      sealSessionCookie(session.sid, { id: user.id, login: user.login }, session.expiresAt),
      sessionCookieOptions(),
    );
    clearStateCookie(response);
    return response;
  } catch (error) {
    // Keep diagnostic context in server logs without ever logging OAuth codes,
    // access tokens, client secrets, or the full callback URL.
    console.error("[github-oauth] callback failed", {
      stage,
      name: error instanceof Error ? error.name : "UnknownError",
      message: errorSummary(error),
      vercelId: request.headers.get("x-vercel-id") || undefined,
    });
    return clearStateCookie(jsonError(
      `GitHub sign-in failed during ${stage.replace(/_/g, " ")}. Please retry; if it repeats, check the Vercel function log for [github-oauth].`,
      502,
    ));
  }
}
