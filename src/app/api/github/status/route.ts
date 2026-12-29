import { NextResponse } from "next/server";
import { githubConnected, isApiError, requireUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const connected = await githubConnected(user.id);
  return NextResponse.json({ connected, login: user.login, avatarUrl: user.avatarUrl });
}
