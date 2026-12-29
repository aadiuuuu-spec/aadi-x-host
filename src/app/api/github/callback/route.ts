import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { seal, sessionCookieName } from "@/lib/session";

export const dynamic = "force-dynamic";
const OWNER_LOGIN = "aadiuuuu-spec";

function validState(state: string | null, secret: string): boolean {
  if (!state || state.length > 2048) return false;
  const separator = state.lastIndexOf(".");
  if (separator <= 0) return false;
  const payload = state.slice(0, separator);
  const supplied = state.slice(separator + 1);
  const expected = createHmac("sha256", secret).update(payload).digest();
  let decoded: Buffer;
  try { decoded = Buffer.from(supplied, "base64url"); } catch { return false; }
  if (decoded.length !== expected.length || !timingSafeEqual(decoded, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { nonce?: string; issuedAt?: number };
    return typeof data.nonce === "string" && data.nonce.length >= 20 &&
      typeof data.issuedAt === "number" &&
      data.issuedAt <= Date.now() + 60_000 &&
      Date.now() - data.issuedAt <= 10 * 60_000;
  } catch { return false; }
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  const authSecret = process.env.AUTH_SECRET;

  if (!authSecret || authSecret.length < 32 || !validState(state, authSecret)) {
    return NextResponse.json({ error: "GitHub sign-in expired or its security check failed. Please start again from the dashboard login page." }, { status: 400 });
  }
  if (!code) {
    return NextResponse.json({ error: "GitHub did not return an authorization code. Start sign-in again." }, { status: 400 });
  }
  if (!clientId || !clientSecret) {
    return NextResponse.json({ error: "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET." }, { status: 503 });
  }

  try {
    const exchange = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
      cache: "no-store",
    });
    if (!exchange.ok) {
      return NextResponse.json({ error: "GitHub rejected the authorization-code exchange. Try connecting again." }, { status: 502 });
    }
    const payload = await exchange.json() as { access_token?: string; error?: string };
    if (!payload.access_token) {
      return NextResponse.json({ error: "GitHub did not return an access token. Check the OAuth app credentials and try again." }, { status: 502 });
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
      return NextResponse.json({ error: "Could not verify the GitHub account. Try connecting again." }, { status: 502 });
    }
    const profile = await profileResponse.json() as { login?: string };
    if (profile.login?.toLowerCase() !== OWNER_LOGIN) {
      return NextResponse.json({ error: `Access denied. Only GitHub account @${OWNER_LOGIN} can use this dashboard.` }, { status: 403 });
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
    return response;
  } catch {
    return NextResponse.json({ error: "GitHub sign-in could not be completed because of a network or server error. Try again." }, { status: 502 });
  }
}
