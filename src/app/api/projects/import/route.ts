import { NextRequest, NextResponse } from "next/server";
import { audit, getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPO_FULL_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_IMPORT = 100;

function githubApiBase() {
  return (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}

// One-time importer for the legacy browser project list
// (localStorage["aadi-host-projects"]). Each repository is re-verified with the
// signed-in user's GitHub token before a row is created.
export async function POST(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const token = await getGitHubToken(user.id);
  if (!token) return jsonError("Connect GitHub first.", 401);

  const body = (await request.json().catch(() => null)) as { projects?: unknown } | null;
  if (!body || !Array.isArray(body.projects)) {
    return jsonError("Send { projects: [{ fullName }] } to import.", 400);
  }
  const items = body.projects.slice(0, MAX_IMPORT);
  let imported = 0;
  let skipped = 0;

  for (const item of items) {
    const fullName = item && typeof item === "object" && "fullName" in item ? item.fullName : undefined;
    if (typeof fullName !== "string" || !REPO_FULL_NAME.test(fullName)) {
      skipped += 1;
      continue;
    }
    const verified = await fetch(`${githubApiBase()}/repos/${fullName}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
    });
    if (!verified.ok) {
      skipped += 1;
      continue;
    }
    const repo = (await verified.json().catch(() => null)) as {
      name?: string;
      full_name?: string;
      private?: boolean;
      html_url?: string;
      default_branch?: string;
    } | null;
    if (!repo?.name || !repo.full_name) {
      skipped += 1;
      continue;
    }
    const inserted = await query(
      `insert into projects (owner_id, name, source_type, repo_full_name, repo_url, default_branch, is_private)
       values ($1, $2, 'github', $3, $4, $5, $6)
       on conflict (owner_id, repo_full_name) do nothing
       returning id`,
      [user.id, repo.name.slice(0, 100), repo.full_name, repo.html_url || `https://github.com/${repo.full_name}`, repo.default_branch || "main", repo.private === true],
    );
    if (inserted.rowCount) imported += 1;
    else skipped += 1;
  }

  await audit(user.id, "project.imported", "user", user.id, { imported, skipped });
  return NextResponse.json({ imported, skipped });
}
