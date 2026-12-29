import { NextRequest, NextResponse } from "next/server";
import { audit, getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/errors";
import { createOwnedProject, QuotaExceededError, remainingProjectSlots } from "@/lib/projects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPO_FULL_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_IMPORT = 100;

function githubApiBase() {
  return (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}

// One-time importer for the legacy browser project list
// (localStorage["aadi-host-projects"]). Each repository is re-verified with the
// signed-in user's GitHub token before a row is created, and the plan's
// maxApps quota is enforced inside the same locked transaction as creation.
export async function POST(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const token = await getGitHubToken(user.id);
  if (!token) return jsonError("Connect GitHub first.", 401);

  const body = (await request.json().catch(() => null)) as { projects?: unknown } | null;
  if (!body || !Array.isArray(body.projects)) {
    return jsonError("Send { projects: [{ fullName }] } to import.", 400);
  }

  const slots = await remainingProjectSlots(user.id, user.plan);
  if (slots.remaining <= 0) {
    return jsonError(`Project limit reached for your plan (${slots.limits.maxApps} projects).`, 429);
  }

  const items = body.projects.slice(0, Math.min(MAX_IMPORT, slots.remaining));
  let imported = 0;
  let skipped = 0;
  let quotaReached = false;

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
    try {
      const project = await createOwnedProject({
        userId: user.id,
        planName: user.plan,
        name: repo.name.slice(0, 100),
        sourceType: "github",
        repoFullName: repo.full_name,
        repoUrl: repo.html_url || `https://github.com/${repo.full_name}`,
        defaultBranch: repo.default_branch || "main",
        isPrivate: repo.private === true,
      });
      if (project) imported += 1;
      else skipped += 1;
    } catch (error) {
      if (error instanceof QuotaExceededError) {
        quotaReached = true;
        break;
      }
      throw error;
    }
  }

  const notAttempted = body.projects.length - items.length;
  await audit(user.id, "project.imported", "user", user.id, { imported, skipped, quotaReached });
  return NextResponse.json({ imported, skipped, quotaReached, notAttempted: Math.max(0, notAttempted) });
}
