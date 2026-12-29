import { NextRequest, NextResponse } from "next/server";
import { getGitHubToken } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Context = { params: Promise<{ path: string[] }> };
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function allowed(method: string, parts: string[]) {
  const p = parts.join("/");
  if (p === "health" || p === "capabilities" || p === "apps") return method === "GET" || (p === "apps" && method === "POST");
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)) return ["GET", "PATCH", "DELETE"].includes(method);
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/deployments$/.test(p)) return ["GET", "POST"].includes(method);
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/(start|stop|restart)$/.test(p)) return method === "POST";
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/(logs|metrics|domains)$/.test(p)) return method === "GET" || (p.endsWith("/domains") && method === "POST");
  if (/^apps\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/domains\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)) return method === "DELETE";
  if (/^deployments\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(p)) return method === "GET";
  if (/^deployments\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/logs$/.test(p)) return method === "GET";
  return false;
}

async function proxy(request: NextRequest, context: Context) {
  const base = process.env.RUNTIME_API_URL?.trim().replace(/\/+$/, "");
  const token = process.env.RUNTIME_API_TOKEN;
  if (!base || !token) return NextResponse.json({ error: "Your hosting backend is not configured yet. Add RUNTIME_API_URL and RUNTIME_API_TOKEN to the dashboard deployment environment." }, { status: 503 });

  let upstream: URL;
  try { upstream = new URL(base); } catch { return NextResponse.json({ error: "RUNTIME_API_URL is invalid." }, { status: 500 }); }
  if (upstream.protocol !== "https:" && process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "The hosting API must use HTTPS in production." }, { status: 500 });
  }

  const { path = [] } = await context.params;
  if (!path.length || path.some(part => !ID.test(part)) || !allowed(request.method, path)) {
    return NextResponse.json({ error: "Unsupported runtime API operation." }, { status: 404 });
  }

  const target = new URL(\`\${upstream.toString().replace(/\\/$/, "")}/\${path.map(encodeURIComponent).join("/")}\`);
  request.nextUrl.searchParams.forEach((value, key) => target.searchParams.append(key, value));

  const headers = new Headers({
    Accept: "application/json",
    Authorization: \`Bearer \${token}\`,
    "X-Request-Source": "aadi-x-host",
  });
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("Content-Type", contentType);

  const init: RequestInit = { method: request.method, headers, cache: "no-store", signal: AbortSignal.timeout(25_000) };
  if (["POST", "PATCH"].includes(request.method)) {
    const raw = await request.text();
    if (raw.length > 1024 * 1024) return NextResponse.json({ error: "Runtime request body exceeds 1 MB." }, { status: 413 });
    init.body = raw;
  }

  if (path.join("/") === "apps" && request.method === "POST") {
    const githubToken = await getGitHubToken();
    if (githubToken) headers.set("X-Source-GitHub-Token", githubToken);
  }

  try {
    const response = await fetch(target, init);
    const body = await response.text();
    return new NextResponse(body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message = error instanceof Error && error.name === "TimeoutError"
      ? "The hosting API did not respond within 25 seconds."
      : "Could not reach your hosting API. Check its URL, TLS certificate and network access.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function GET(request: NextRequest, context: Context) { return proxy(request, context); }
export async function POST(request: NextRequest, context: Context) { return proxy(request, context); }
export async function PATCH(request: NextRequest, context: Context) { return proxy(request, context); }
export async function DELETE(request: NextRequest, context: Context) { return proxy(request, context); }
