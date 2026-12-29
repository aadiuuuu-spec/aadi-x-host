import { NextResponse } from "next/server";
import { githubConnected, isApiError, requireUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const connected = await githubConnected(user.id);
  return NextResponse.json({
    user: {
      id: user.id,
      login: user.login,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      role: user.role,
      plan: user.plan,
    },
    github: { connected },
  });
}
