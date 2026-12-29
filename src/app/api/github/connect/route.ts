import { NextRequest, NextResponse } from "next/server";
import { createHmac, randomBytes } from "node:crypto";

export const dynamic = "force-dynamic";

function signedState(secret: string) {
  const payload = Buffer.from(JSON.stringify({
    nonce: randomBytes(24).toString("base64url"),
    issuedAt: Date.now(),
  })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export async function GET(request: NextRequest) {
  const id = process.env.GITHUB_CLIENT_ID;
  const secret = process.env.AUTH_SECRET;
  if (!id || !secret || secret.length < 32) {
    return NextResponse.json({ error: "GitHub OAuth is not configured. Set GITHUB_CLIENT_ID and AUTH_SECRET." }, { status: 503 });
  }

  const state = signedState(secret);
  const callback = new URL("/api/github/callback", request.url);
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", id);
  url.searchParams.set("redirect_uri", callback.toString());
  url.searchParams.set("scope", "read:user repo");
  url.searchParams.set("state", state);

  return NextResponse.redirect(url);
}
