import { NextRequest, NextResponse } from "next/server";
import { getGitHubToken, isApiError, requireUser } from "@/lib/auth";
import { jsonError } from "@/lib/errors";
import { ownedProjectByRepo, ownedProjectRows } from "@/lib/ownership";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type VercelProject = { id: string; name: string; link?: { repo?: string } };
type VercelDeployment = {
  id: string;
  url?: string;
  readyState?: string;
  uid: string;
  state: string;
  createdAt: number;
  target?: string;
};
type DeploymentList = { deployments?: VercelDeployment[] };

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function slug(value: string) {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 52) || "project"
  );
}

function legacyEnabled() {
  return process.env.LEGACY_VERCEL_DEPLOY_ENABLED === "true";
}

function disabledResponse() {
  return jsonError(
    "The legacy Vercel deploy route is disabled. Use the project deployment endpoint instead.",
    410,
  );
}

async function api<T = Record<string, unknown>>(path: string, method = "GET", body?: unknown): Promise<T> {
  const token = process.env.VERCEL_TOKEN;
  if (!token) throw new Error("VERCEL_TOKEN is not configured on the server.");
  const url = new URL(`https://api.vercel.com${path}`);
  if (process.env.VERCEL_TEAM_ID) url.searchParams.set("teamId", process.env.VERCEL_TEAM_ID);
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error?.message || data.message || `Vercel API returned ${response.status}`);
  }
  return data as T;
}

async function authorizedRepo(fullName: string, token: string) {
  const response = await fetch(`https://api.github.com/repos/${fullName}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("GitHub could not verify this repository with the connected account.");
  return (await response.json()) as {
    id: number;
    full_name: string;
    name: string;
    default_branch: string;
    private: boolean;
    html_url: string;
  };
}

export async function POST(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!legacyEnabled()) return disabledResponse();

  const body = (await request.json().catch(() => null)) as
    | { repository?: string; framework?: string; rootDirectory?: string }
    | null;
  const fullName = body?.repository || "";
  if (!REPO_PATTERN.test(fullName)) {
    return NextResponse.json({ error: "Use a GitHub repository in owner/name format." }, { status: 400 });
  }

  // Legacy route only operates on projects owned by the signed-in user.
  const owned = await ownedProjectByRepo(user.id, fullName);
  if (!owned) return jsonError("Project not found in your workspace.", 404);

  const githubToken = await getGitHubToken(user.id);
  if (!githubToken) return jsonError("Connect GitHub first.", 401);
  if (!process.env.VERCEL_TOKEN) {
    return NextResponse.json(
      { error: "Add VERCEL_TOKEN to this server environment. Provider tokens are never sent to the browser." },
      { status: 503 },
    );
  }

  try {
    const repo = await authorizedRepo(fullName, githubToken);
    if (repo.full_name.toLowerCase() !== owned.repo_full_name.toLowerCase()) {
      return jsonError("Project not found in your workspace.", 404);
    }
    // Namespace by full repo name so two users cannot collide on a shared team.
    const name = slug(repo.full_name);
    let project: VercelProject | null = null;
    let created = false;
    try {
      project = await api<VercelProject>(`/v9/projects/${encodeURIComponent(name)}`);
    } catch {
      project = null;
    }
    if (project && (project.link?.repo || "").toLowerCase() !== repo.full_name.toLowerCase()) {
      return NextResponse.json(
        {
          error: `A Vercel project named ${name} already exists but is not linked to ${repo.full_name}. Rename the repository or project before retrying.`,
        },
        { status: 409 },
      );
    }
    if (!project) {
      project = await api<VercelProject>("/v11/projects", "POST", {
        name,
        gitRepository: { type: "github", repo: repo.full_name },
        ...(body?.framework ? { framework: body.framework } : {}),
        ...(body?.rootDirectory ? { rootDirectory: body.rootDirectory } : {}),
      });
      created = true;
    }
    if (!created) {
      const deployment = await api<VercelDeployment>("/v13/deployments", "POST", {
        name,
        target: "production",
        gitSource: { type: "github", repoId: String(repo.id), ref: repo.default_branch },
      });
      return NextResponse.json({
        ok: true,
        created: false,
        project: { id: project.id, name: project.name },
        deployment: { id: deployment.id, url: deployment.url, state: deployment.readyState || "QUEUED" },
        dashboardUrl: `https://vercel.com/${process.env.VERCEL_TEAM_SLUG || "dashboard"}/${name}`,
      });
    }
    return NextResponse.json({
      ok: true,
      created: true,
      project: { id: project.id, name: project.name },
      deployment: { state: "CREATED", message: "Vercel Git integration should start the first production build." },
      dashboardUrl: "https://vercel.com/dashboard",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Deployment provider failed.";
    const lower = message.toLowerCase();
    const status = lower.includes("already exists") || lower.includes("already been taken") ? 409 : lower.includes("not configured") ? 503 : 400;
    return NextResponse.json(
      {
        error:
          lower.includes("github integration") || lower.includes("install the github")
            ? "Vercel cannot access this repository yet. Grant the Vercel GitHub App access to it, then retry."
            : message,
      },
      { status },
    );
  }
}

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (isApiError(user)) return user;
  if (!legacyEnabled()) return disabledResponse();

  const name = request.nextUrl.searchParams.get("project");
  if (!name || !/^[a-z0-9-]{1,52}$/.test(name)) {
    return NextResponse.json({ error: "Provide a valid Vercel project name." }, { status: 400 });
  }
  if (!(await getGitHubToken(user.id))) return jsonError("Connect GitHub first.", 401);

  // Resolve the requested project name against the signed-in user's projects
  // before calling Vercel, so the shared provider token cannot be used to read
  // another tenant's deployments.
  const rows = await ownedProjectRows(user.id);
  const owned = rows.find((row) => {
    const repoName = row.repo_full_name.split("/")[1] || "";
    return slug(repoName) === name;
  });
  if (!owned) return jsonError("Project not found in your workspace.", 404);
  if (!process.env.VERCEL_TOKEN) {
    return NextResponse.json(
      { error: "Add VERCEL_TOKEN to this server environment. Provider tokens are never sent to the browser." },
      { status: 503 },
    );
  }

  try {
    const vercelName = slug(owned.repo_full_name);
    const project = await api<VercelProject>(`/v9/projects/${encodeURIComponent(vercelName)}`);
    const result = await api<DeploymentList>(`/v6/deployments?projectId=${encodeURIComponent(project.id)}&limit=20`);
    return NextResponse.json({
      project: { id: project.id, name: project.name },
      deployments: (result.deployments || []).map((d) => ({
        id: d.uid,
        url: d.url,
        state: d.state,
        createdAt: d.createdAt,
        target: d.target,
      })),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load deployments." },
      { status: 400 },
    );
  }
}
