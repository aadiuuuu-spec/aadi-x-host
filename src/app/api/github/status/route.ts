import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getGitHubToken, unseal } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function GET() {
  const token = await getGitHubToken();
  if (!token) return NextResponse.json({ connected: false });
  const jar = await cookies();
  const raw = jar.get("aadi_host_session")?.value;
  const session = raw ? unseal(raw) as { login?: string } | null : null;
  return NextResponse.json({ connected: true, login: session?.login || "" });
}
