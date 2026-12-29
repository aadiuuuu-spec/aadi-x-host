import { NextRequest, NextResponse } from "next/server";
import { seal, sessionCookieName } from "@/lib/session";

export const dynamic = "force-dynamic";
const OWNER_LOGIN = "aadiuuuu-spec";

function clearState(response: NextResponse) {
  response.cookies.set("aadi_host_oauth_state", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expected = request.cookies.get("aadi_host_oauth_state")?.value;

  if (!code || !state || !expected || state !== expected) {
    return clearState(NextResponse.json({ error: "GitHub sign-in state validation failed. Start the sign-in process again." }, { status: 400 }));
  }

  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const authSecret = process.env.AUTH_SECRET;
  if (!clientId || !clientSecret || !authSecret || authSecret.length < 32) {
    return clearState(NextResponse.json({ error: "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and a 32+ character AUTH_SECRET." }, { status: 503 }));
  }

  try {
    const exchange = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      cache: "no-store",
    });
    if (!exchange.ok) {
      return clearState(NextResponse.json({ error: "GitHub rejected the authorization-code exchange. Try connecting again." }, { status: 502 }));
    }

    const payload = await exchange.json() as { access_token?: string };
    if (!payload.access_token) {
      return clearState(NextResponse.json({ error: "GitHub did not return an access token. Try connecting again." }, { status: 502 }));
    }

    const profileResponse = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${payload.access_token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
    });
    if (!profileResponse.ok) {
      return clearState(NextResponse.json({ error: "Could not verify the GitHub account. Try connecting again." }, { status: 502 }));
    }

    const profile = await profileResponse.json() as { login?: string };
    if (profile.login?.toLowerCase() !== OWNER_LOGIN) {
      return clearState(NextResponse.json({ error: `Access denied. Only GitHub account @${OWNER_LOGIN} can use this dashboard.` }, { status: 403 }));
    }

    const response = NextResponse.redirect(new URL("/?github=connected", request.url));
    response.cookies.set(sessionCookieName, seal({
      accessToken: payload.access_token,
      login: profile.login,
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    }), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
    return clearState(response);
  } catch {
    return clearState(NextResponse.json({ error: "GitHub sign-in could not be completed because of a network or server error. Try again." }, { status: 502 }));
  }
}
