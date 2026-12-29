import { NextResponse } from "next/server";
import { getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const token = await getGitHubToken(user.id);
  if (!token) return jsonError("Connect GitHub first.", 401);
  const apiBase = (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
  const response = await fetch(
    `${apiBase}/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
    },
  );
  if (!response.ok) return jsonError("GitHub repository request failed.", response.status >= 500 ? 502 : response.status);
  const repos = (await response.json()) as Array<{
    id: number;
    full_name: string;
    name: string;
    private: boolean;
    default_branch: string;
    html_url: string;
    updated_at: string;
  }>;
  return NextResponse.json({
    repositories: repos.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      name: r.name,
      private: r.private,
      defaultBranch: r.default_branch,
      url: r.html_url,
      updatedAt: r.updated_at,
    })),
  });
}
