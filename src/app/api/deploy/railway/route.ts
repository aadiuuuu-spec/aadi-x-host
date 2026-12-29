import { NextRequest, NextResponse } from "next/server";
import { getGitHubToken } from "@/lib/session";

export const dynamic = "force-dynamic";

type RailwayResult<T> = { data?: T; errors?: Array<{ message?: string }> };
const ENDPOINT = "https://backboard.railway.com/graphql/v2";

async function railway<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
  });
  const payload = await response.json() as RailwayResult<T>;
  if (!response.ok || payload.errors?.length || !payload.data) {
    throw new Error(payload.errors?.map((item) => item.message).filter(Boolean).join("; ") || `Railway API returned ${response.status}`);
  }
  return payload.data;
}

function safeName(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "aadi-host-app";
}

async function verifyRepository(fullName: string, token: string) {
  const response = await fetch(`https://api.github.com/repos/${fullName}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("GitHub could not verify this repository using the connected account.");
  return await response.json() as { full_name: string; name: string; default_branch: string; private: boolean };
}

export async function POST(request: NextRequest) {
  const githubToken = await getGitHubToken();
  if (!githubToken) return NextResponse.json({ error: "Connect the owner GitHub account first." }, { status: 401 });
  const railwayToken = process.env.RAILWAY_TOKEN;
  if (!railwayToken) return NextResponse.json({ error: "Railway is not connected yet. Add RAILWAY_TOKEN to the server environment before deploying." }, { status: 503 });

  const body = await request.json().catch(() => null) as {
    repository?: string; branch?: string; projectName?: string; serviceName?: string;
    rootDirectory?: string; buildCommand?: string; startCommand?: string;
    variables?: Record<string, string>;
  } | null;
  const fullName = body?.repository?.trim() || "";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(fullName)) {
    return NextResponse.json({ error: "Choose a valid GitHub repository." }, { status: 400 });
  }
  const variables = body?.variables || {};
  const entries = Object.entries(variables);
  if (entries.length > 50 || entries.some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string" || value.length > 10000)) {
    return NextResponse.json({ error: "Environment variables must use valid names and values (maximum 50 entries)." }, { status: 400 });
  }
  try {
    const repo = await verifyRepository(fullName, githubToken);
    const branch = (body?.branch || repo.default_branch || "main").trim();
    if (!/^[A-Za-z0-9._/-]{1,120}$/.test(branch) || branch.includes("..")) {
      return NextResponse.json({ error: "Invalid Git branch name." }, { status: 400 });
    }

    const projectName = safeName(body?.projectName || repo.name);
    const serviceName = safeName(body?.serviceName || repo.name);

    const projectData = await railway<{ projectCreate: { id: string; name?: string } }>(
      railwayToken,
      "mutation CreateProject($input: ProjectCreateInput!) { projectCreate(input: $input) { id name } }",
      { input: { name: projectName } },
    );
    const projectId = projectData.projectCreate.id;

    const envData = await railway<{ environments: { edges: Array<{ node: { id: string; name: string } }> } }>(
      railwayToken,
      "query Environments($projectId: String!) { environments(projectId: $projectId, isEphemeral: false) { edges { node { id name } } } }",
      { projectId },
    );
    const environment = envData.environments.edges.find((edge) => edge.node.name.toLowerCase() === "production")?.node || envData.environments.edges[0]?.node;
    if (!environment) throw new Error("Railway created the project but did not return a production environment.");

    const serviceData = await railway<{ serviceCreate: { id: string; name?: string } }>(
      railwayToken,
      "mutation CreateService($input: ServiceCreateInput!) { serviceCreate(input: $input) { id name } }",
      { input: { projectId, name: serviceName, source: { repo: repo.full_name }, branch, environmentId: environment.id } },
    );
    const serviceId = serviceData.serviceCreate.id;

    const config: Record<string, unknown> = {};
    if (body?.rootDirectory?.trim()) config.rootDirectory = body.rootDirectory.trim();
    if (body?.buildCommand?.trim()) config.buildCommand = body.buildCommand.trim();
    if (body?.startCommand?.trim()) config.startCommand = body.startCommand.trim();
    if (Object.keys(config).length) {
      await railway(
        railwayToken,
        "mutation UpdateServiceInstance($serviceId: String!, $environmentId: String!, $input: ServiceInstanceUpdateInput!) { serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input) }",
        { serviceId, environmentId: environment.id, input: config },
      );
    }

    if (entries.length) {
      const mapped = Object.fromEntries(entries);
      await railway(
        railwayToken,
        "mutation SetVariables($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }",
        { input: { projectId, environmentId: environment.id, serviceId, variables: mapped } },
      );
    }

    await railway(
      railwayToken,
      "mutation CommitStaged($environmentId: String!) { environmentPatchCommitStaged(environmentId: $environmentId) }",
      { environmentId: environment.id },
    );
    const deployment = await railway<{ serviceInstanceDeployV2: string }>(
      railwayToken,
      "mutation DeployService($serviceId: String!, $environmentId: String!) { serviceInstanceDeployV2(serviceId: $serviceId, environmentId: $environmentId) }",
      { serviceId, environmentId: environment.id },
    );

    return NextResponse.json({
      ok: true,
      provider: "railway",
      project: { id: projectId, name: projectName },
      service: { id: serviceId, name: serviceName },
      environment: { id: environment.id, name: environment.name },
      deployment: { id: deployment.serviceInstanceDeployV2, state: "QUEUED" },
      dashboardUrl: `https://railway.com/project/${projectId}`,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Railway deployment failed.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
