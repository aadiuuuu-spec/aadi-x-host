import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const id = process.env.GITHUB_CLIENT_ID;
  const secret = process.env.AUTH_SECRET;
  if (!id || !secret || secret.length < 32) return NextResponse.json({ error: "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and AUTH_SECRET." }, { status: 503 });
  const state = randomBytes(24).toString("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", id);
  url.searchParams.set("redirect_uri", new URL("/api/github/callback", request.url).toString());
  url.searchParams.set("scope", "read:user repo");
  url.searchParams.set("state", state);
  const response = NextResponse.redirect(url);
  response.cookies.set("aadi_host_oauth_state", state, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 600 });
  return response;
}
