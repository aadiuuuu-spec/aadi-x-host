import { NextRequest, NextResponse } from "next/server";
import { seal, sessionCookieName } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expected = request.cookies.get("aadi_host_oauth_state")?.value;
  if (!code || !state || !expected || state !== expected) return NextResponse.redirect(new URL("/?github=state_error", request.url));
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (!clientId || !clientSecret || !process.env.AUTH_SECRET) return NextResponse.redirect(new URL("/?github=not_configured", request.url));
  const exchange = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code })
  });
  if (!exchange.ok) return NextResponse.redirect(new URL("/?github=exchange_failed", request.url));
  const payload = await exchange.json() as { access_token?: string; error?: string };
  if (!payload.access_token) return NextResponse.redirect(new URL("/?github=exchange_failed", request.url));
  const profileResponse = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${payload.access_token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, cache: "no-store" });
  if (!profileResponse.ok) return NextResponse.redirect(new URL("/?github=profile_failed", request.url));
  const profile = await profileResponse.json() as { login?: string };
  const response = NextResponse.redirect(new URL("/?github=connected", request.url));
  response.cookies.set(sessionCookieName, seal({ accessToken: payload.access_token, login: profile.login, expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 }), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 7 * 24 * 60 * 60 });
  response.cookies.delete("aadi_host_oauth_state");
  return response;
}
