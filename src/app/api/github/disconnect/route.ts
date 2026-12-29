import { NextResponse } from "next/server";
import { audit, deleteGitHubConnection, isApiError, requireUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const user = await requireUser();
  if (isApiError(user)) return user;
  await deleteGitHubConnection(user.id);
  await audit(user.id, "github.disconnected", "user", user.id);
  return NextResponse.json({ ok: true });
}
