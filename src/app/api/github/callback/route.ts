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

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");
  const oauthErrorDescription = url.searchParams.get("error_description");
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const authSecret = process.env.AUTH_SECRET;

  // The signed, time-limited state already contains a cryptographically random nonce.
  // Requiring a second cookie breaks OAuth in browsers that drop callback cookies;
  // verifying the HMAC and timestamp provides the CSRF protection without that dependency.
  const stateResult = authSecret && authSecret.length >= 32 ? verifyOAuthState(state, authSecret) : { ok: false as const };

  if (!stateResult.ok) {
    return clearStateCookie(
      jsonError(
        "GitHub sign-in expired or its security check failed. Please start again from the dashboard login page.",
        400,
      ),
    );
  }
  if (oauthError) {
    const detail = oauthErrorDescription ? `: ${oauthErrorDescription.slice(0, 240)}` : "";
    return clearStateCookie(
      jsonError(`GitHub authorization was not completed (${oauthError})${detail}.`, 400),
    );
  }
  if (!code) {
    return clearStateCookie(
      jsonError("GitHub callback arrived without an authorization code or an OAuth error. Check the GitHub OAuth App callback URL and try again.", 400),
    );
  }
  if (!clientId || !clientSecret) {
    return clearStateCookie(
      jsonError("GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.", 503),
    );
  }
  if (!databaseConfigured()) {
    return clearStateCookie(jsonError("The database is not configured yet.", 503));
  }

  try {
    const exchange = await fetch(`${githubOAuthBase()}/login/oauth/access_token`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      cache: "no-store",
    });
    if (!exchange.ok) {
      return clearStateCookie(
        jsonError("GitHub rejected the authorization-code exchange. Try connecting again.", 502),
      );
    }
    const payload = (await exchange.json()) as { access_token?: string; scope?: string; error?: string };
    if (!payload.access_token) {
      return clearStateCookie(
        jsonError("GitHub did not return an access token. Check the OAuth app credentials and try again.", 502),
      );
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
      return clearStateCookie(
        jsonError("Could not verify the GitHub account. Try connecting again.", 502),
      );
    }
    const profile = (await profileResponse.json()) as {
      id?: number;
      login?: string;
      name?: string | null;
      avatar_url?: string | null;
    };
    if (typeof profile.id !== "number" || typeof profile.login !== "string" || !profile.login) {
      return clearStateCookie(
        jsonError("GitHub did not return a usable account profile. Try connecting again.", 502),
      );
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
    clearStateCookie(response);
    return response;
  } catch {
    return clearStateCookie(
      jsonError(
        "GitHub sign-in could not be completed because of a network or server error. Try again.",
        502,
      ),
    );
  }
}
