import { NextRequest, NextResponse } from "next/server";
async function sessionLogin(cookie: string, secret: string): Promise<string | null> {
  try {
    const raw = Uint8Array.from(atob(cookie.replace(/-/g,"+").replace(/_/g,"/")), c => c.charCodeAt(0));
    if (raw.length < 29) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["decrypt"]);
    const ciphertext = new Uint8Array(raw.length - 12);
    ciphertext.set(raw.subarray(28), 0);
    ciphertext.set(raw.subarray(12,28), raw.length - 28);
    const plain = await crypto.subtle.decrypt({ name:"AES-GCM", iv:raw.subarray(0,12), tagLength:128 }, key, ciphertext);
    const session = JSON.parse(new TextDecoder().decode(plain));
    return typeof session.login === "string" && session.expiresAt > Date.now() ? session.login : null;
  } catch { return null; }
}
export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (path === "/login" || path.startsWith("/api/github/connect") || path.startsWith("/api/github/callback") || path === "/api/health" || path.startsWith("/_next") || path === "/favicon.ico") return NextResponse.next();
  const secret = process.env.AUTH_SECRET;
  const cookie = request.cookies.get("aadi_host_session")?.value;
  const login = secret && cookie ? await sessionLogin(cookie, secret) : null;
  if (login !== "aadiuuuu-spec") {
    if (path.startsWith("/api/")) return NextResponse.json({ error:"Owner authentication required." }, { status:401 });
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}
export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
