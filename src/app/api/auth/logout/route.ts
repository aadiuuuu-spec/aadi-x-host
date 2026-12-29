import { NextResponse } from "next/server";
import { destroySession, readSessionSid } from "@/lib/auth";
import { sessionCookieName, sessionCookieOptions } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const sid = await readSessionSid();
  if (sid) {
    try {
      await destroySession(sid);
    } catch {
      // Clearing the cookie still signs this browser out; the row expires on its own.
    }
  }
  const response = NextResponse.json({ ok: true });
  response.cookies.set(sessionCookieName, "", { ...sessionCookieOptions(), maxAge: 0 });
  return response;
}
