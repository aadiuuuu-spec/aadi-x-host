import { NextRequest, NextResponse } from "next/server";
type PackageManifest = { dependencies?:Record<string,string>; devDependencies?:Record<string,string>; scripts?:Record<string,string> };
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null) as { files?: Record<string, string> } | null;
  const files = body?.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) return NextResponse.json({ error: "Send a files object containing manifest text." }, { status: 400 });
  const packageJson = typeof files["package.json"] === "string" ? safeJson(files["package.json"]) : null;
  const pyproject = typeof files["pyproject.toml"] === "string" ? files["pyproject.toml"] : "";
  const requirements = typeof files["requirements.txt"] === "string" ? files["requirements.txt"] : "";
  const hasIndex = typeof files["index.html"] === "string";
  const result = packageJson
    ? { runtime: "Node.js", framework: detectNode(packageJson), installCommand: "npm install", buildCommand: packageJson.scripts?.build ? "npm run build" : "", startCommand: packageJson.scripts?.start ? "npm start" : packageJson.scripts?.dev ? "npm run dev" : "", confidence: "high" }
    : (pyproject || requirements)
      ? { runtime: "Python", framework: pyproject.includes("[tool.poetry]") ? "Poetry" : pyproject.includes("[project]") ? "Python project" : "Python", installCommand: "pip install -r requirements.txt", buildCommand: "", startCommand: "Configure the web entrypoint or worker command", confidence: "medium" }
      : hasIndex ? { runtime: "Static", framework: "HTML", installCommand: "", buildCommand: "", startCommand: "", confidence: "high" } : { runtime: "Unknown", framework: "Unknown", installCommand: "", buildCommand: "", startCommand: "", confidence: "low" };
  return NextResponse.json({ detection: result });
}
function safeJson(value: string):PackageManifest|null { try { return JSON.parse(value) as PackageManifest; } catch { return null; } }
function detectNode(pkg: PackageManifest) {
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  if (deps.next) return "Next.js";
  if (deps.vite && deps.react) return "React + Vite";
  if (deps.react) return "React";
  if (deps.vue) return "Vue";
  if (deps.svelte) return "Svelte";
  if (deps.express) return "Express";
  if (deps.fastify) return "Fastify";
  return "Node.js";
}
