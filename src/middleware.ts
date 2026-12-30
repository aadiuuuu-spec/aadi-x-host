import { NextRequest, NextResponse } from "next/server";

type SessionPayload = { v: 2; sid: string; uid: string; login: string; exp: number };

// Coarse edge gate only. Session revocation and ownership are enforced in
// route handlers against the database (the edge runtime cannot use pg).
async function readSession(cookie: string, secret: string): Promise<SessionPayload | null> {
  try {
    const raw = Uint8Array.from(atob(cookie.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    if (raw.length < 29) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["decrypt"]);
    const ciphertext = new Uint8Array(raw.length - 12);
    ciphertext.set(raw.subarray(28), 0);
    ciphertext.set(raw.subarray(12, 28), raw.length - 28);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: raw.subarray(0, 12), tagLength: 128 },
      key,
      ciphertext,
    );
    const session = JSON.parse(new TextDecoder().decode(plain)) as Partial<SessionPayload>;
    if (session.v !== 2) return null;
    if (typeof session.sid !== "string" || typeof session.uid !== "string") return null;
    if (typeof session.exp !== "number" || session.exp <= Date.now()) return null;
    return session as SessionPayload;
  } catch {
    return null;
  }
}

function crossSiteRequest(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host;
    const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const host = forwarded || request.headers.get("host");
    return !host || originHost !== host;
  } catch {
    return true;
  }
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (
    path === "/login" ||
    path.startsWith("/api/github/connect") ||
    path.startsWith("/api/github/callback") ||
    path === "/api/health" ||
    path.startsWith("/_next") ||
    path === "/favicon.ico"
  ) {
    return NextResponse.next();
  }
  if (path.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(request.method) && crossSiteRequest(request)) {
    return NextResponse.json({ error: "Cross-site request blocked." }, { status: 403 });
  }
  const secret = process.env.AUTH_SECRET;
  const cookie = request.cookies.get("aadi_host_session")?.value;
  const session = secret && cookie ? await readSession(cookie, secret) : null;
  if (!session) {
    if (path.startsWith("/api/")) return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  const ownerLogin = (process.env.PRIVATE_OWNER_LOGIN || "aadiuuuu-spec").trim().toLowerCase();
  if (!session.login || session.login.toLowerCase() !== ownerLogin) {
    if (path.startsWith("/api/")) return NextResponse.json({ error: "This is a private, single-owner workspace." }, { status: 403 });
    return NextResponse.redirect(new URL("/login?error=private", request.url));
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
