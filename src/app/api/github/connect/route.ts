import { NextRequest, NextResponse } from "next/server";
import { createOAuthState, OAUTH_STATE_COOKIE, oauthStateCookieOptions } from "@/lib/oauth-state";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const id = process.env.GITHUB_CLIENT_ID;
  const secret = process.env.AUTH_SECRET;
  if (!id || !secret || secret.length < 32) {
    return NextResponse.json({ error: "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and AUTH_SECRET." }, { status: 503 });
  }

  const { state, nonce } = createOAuthState(secret);
  const callback = new URL("/api/github/callback", request.url);
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", id);
  url.searchParams.set("redirect_uri", callback.toString());
  url.searchParams.set("scope", "read:user repo");
  url.searchParams.set("state", state);

  const response = NextResponse.redirect(url);
  response.cookies.set(OAUTH_STATE_COOKIE, nonce, oauthStateCookieOptions());
  return response;
}
