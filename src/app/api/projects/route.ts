import { NextRequest, NextResponse } from "next/server";
import { audit, getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { jsonError } from "@/lib/errors";
import { serializeProject } from "@/lib/projects";
import type { ProjectRow } from "@/lib/ownership";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REPO_FULL_NAME = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

const PROJECT_COLUMNS = `p.id, p.owner_id, p.name, p.source_type, p.repo_full_name, p.repo_url,
  p.default_branch, p.is_private, p.runtime, p.root_directory, p.build_command, p.start_command,
  p.cpu_limit, p.memory_limit_mb, p.disk_limit_mb, p.runtime_app_id, p.created_at, p.updated_at,
  (select d.status from deployments d where d.project_id = p.id order by d.created_at desc limit 1) as latest_status`;

function githubApiBase() {
  return (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");
}

export async function GET() {
  const user = await requireUser();
  if (isApiError(user)) return user;
  const result = await query<ProjectRow>(
    `select ${PROJECT_COLUMNS} from projects p where p.owner_id = $1 order by p.created_at desc`,
    [user.id],
  );
  return NextResponse.json({ projects: result.rows.map(serializeProject) });
}

export async function POST(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const repoFullName = typeof body?.repoFullName === "string" ? body.repoFullName.trim() : "";
  if (!REPO_FULL_NAME.test(repoFullName)) {
    return jsonError("Use a GitHub repository in owner/name format.", 400);
  }

  const token = await getGitHubToken(user.id);
  if (!token) return jsonError("Connect GitHub first.", 401);

  const verified = await fetch(`${githubApiBase()}/repos/${repoFullName}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    cache: "no-store",
  });
  if (!verified.ok) {
    if (verified.status === 404) {
      return jsonError("GitHub repository not found or not accessible from your account.", 404);
    }
    return jsonError("Could not verify this repository with GitHub.", verified.status >= 500 ? 502 : 400);
  }
  const repo = (await verified.json().catch(() => null)) as {
    name?: string;
    full_name?: string;
    private?: boolean;
    html_url?: string;
    default_branch?: string;
  } | null;
  if (!repo?.name || !repo.full_name) {
    return jsonError("GitHub returned an incomplete repository record.", 502);
  }

  const sourceType = body?.sourceType === "zip" ? "zip" : "github";
  const inserted = await query<ProjectRow>(
    `insert into projects (owner_id, name, source_type, repo_full_name, repo_url, default_branch, is_private)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (owner_id, repo_full_name) do nothing
     returning id, owner_id, name, source_type, repo_full_name, repo_url, default_branch, is_private,
               runtime, root_directory, build_command, start_command, cpu_limit, memory_limit_mb,
               disk_limit_mb, runtime_app_id, created_at, updated_at`,
    [
      user.id,
      repo.name.slice(0, 100),
      sourceType,
      repo.full_name,
      repo.html_url || `https://github.com/${repo.full_name}`,
      repo.default_branch || "main",
      repo.private === true,
    ],
  );
  if (!inserted.rowCount) {
    return jsonError("This repository is already in your workspace.", 409);
  }

  const project = inserted.rows[0];
  await audit(user.id, "project.created", "project", project.id, { repo: repo.full_name });
  return NextResponse.json({ project: serializeProject(project) }, { status: 201 });
}
