"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  ArrowLeft,
  ExternalLink,
  Globe2,
  KeyRound,
  Plus,
  RefreshCw,
  Rocket,
  ScrollText,
  Trash2,
  X,
} from "lucide-react";
import AppFrame from "@/components/AppFrame";
import { formatDateTime, timeAgo } from "@/lib/format";

type Project = {
  id: string;
  name: string;
  fullName: string;
  private: boolean;
  url: string;
  defaultBranch: string;
  runtime: string;
  status: string;
  runtimeAppId: string | null;
  sourceType: string;
  rootDirectory: string;
  buildCommand: string;
  startCommand: string;
  cpuLimit: number | null;
  memoryLimitMb: number | null;
  diskLimitMb: number | null;
  createdAt: string;
  updatedAt: string;
  envKeys?: string[];
};

type Deployment = {
  id: string;
  status: string;
  url: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

type Domain = {
  id: string;
  hostname: string;
  status: string;
  createdAt: string;
  verifiedAt: string | null;
};

type LogState = { id: string; content: string | null; reason: string | null; loading: boolean };

function statusClass(status: string): string {
  const value = status.toLowerCase();
  if (value === "running" || value === "success" || value === "succeeded" || value === "ready" || value === "deployed") {
    return "status-live";
  }
  if (value === "failed" || value === "error" || value === "crashed") return "status-wait";
  return "status-idle";
}

export default function ProjectPage() {
  const params = useParams<{ id: string }>();
  const projectId = typeof params.id === "string" ? params.id : "";

  const [project, setProject] = useState<Project | null>(null);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [domains, setDomains] = useState<Domain[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [hostname, setHostname] = useState("");
  const [domainBusy, setDomainBusy] = useState(false);
  const [logs, setLogs] = useState<LogState | null>(null);

  const redirectIfUnauthorized = useCallback((status: number) => {
    if (status === 401) {
      window.location.href = "/login";
      return true;
    }
    return false;
  }, []);

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError("");
    try {
      const [projectRes, deploymentsRes, domainsRes] = await Promise.all([
        fetch(`/api/projects/${encodeURIComponent(projectId)}`, { cache: "no-store" }),
        fetch(`/api/projects/${encodeURIComponent(projectId)}/deployments`, { cache: "no-store" }),
        fetch(`/api/projects/${encodeURIComponent(projectId)}/domains`, { cache: "no-store" }),
      ]);
      if (redirectIfUnauthorized(projectRes.status)) return;
      const projectData = await projectRes.json().catch(() => ({}));
      if (!projectRes.ok) throw new Error(typeof projectData.error === "string" ? projectData.error : "Could not load this project.");
      setProject(projectData.project || null);
      const deploymentsData = await deploymentsRes.json().catch(() => ({}));
      setDeployments(deploymentsRes.ok && Array.isArray(deploymentsData.deployments) ? deploymentsData.deployments : []);
      const domainsData = await domainsRes.json().catch(() => ({}));
      setDomains(domainsRes.ok && Array.isArray(domainsData.domains) ? domainsData.domains : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this project.");
    } finally {
      setLoading(false);
    }
  }, [projectId, redirectIfUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  async function deploy() {
    if (busy || !project) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (typeof crypto !== "undefined" && "randomUUID" in crypto) headers["Idempotency-Key"] = crypto.randomUUID();
      const response = await fetch(`/api/projects/${encodeURIComponent(project.id)}/deployments`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Deployment request failed.");
      setNotice(`Deployment queued. Runtime deployment ID: ${data.deployment?.id || "created"}.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Deployment request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function addDomain() {
    if (domainBusy || !project) return;
    const value = hostname.trim();
    if (!value) return;
    setDomainBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(project.id)}/domains`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hostname: value }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not add the domain.");
      setNotice(`Domain ${data.domain?.hostname || value} added. Point its DNS at your runtime host to finish setup.`);
      setHostname("");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add the domain.");
    } finally {
      setDomainBusy(false);
    }
  }

  async function removeDomain(domain: Domain) {
    if (!project) return;
    setError("");
    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}/domains/${encodeURIComponent(domain.id)}`,
        { method: "DELETE" },
      );
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not remove the domain.");
      setDomains((prev) => prev.filter((item) => item.id !== domain.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the domain.");
    }
  }

  async function openLogs(deployment: Deployment) {
    setLogs({ id: deployment.id, content: null, reason: null, loading: true });
    try {
      const response = await fetch(`/api/deployments/${encodeURIComponent(deployment.id)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not load logs.");
      const lines: string[] = Array.isArray(data.logs) ? data.logs : [];
      setLogs({
        id: deployment.id,
        content: lines.length ? lines.join("\n") : null,
        reason:
          lines.length > 0
            ? null
            : (typeof data.logsUnavailableReason === "string" && data.logsUnavailableReason) ||
              "No log output recorded for this deployment yet.",
        loading: false,
      });
    } catch (cause) {
      setLogs({
        id: deployment.id,
        content: null,
        reason: cause instanceof Error ? cause.message : "Could not load logs.",
        loading: false,
      });
    }
  }

  return (
    <AppFrame
      title={project?.name || "Project"}
      subtitle={project?.name || "Project"}
      actions={
        <>
          <Link href="/" className="secondary-btn">
            <ArrowLeft size={13} /> Dashboard
          </Link>
          <button className="secondary-btn" onClick={() => void load()}>
            <RefreshCw size={13} /> Refresh
          </button>
        </>
      }
    >
      {error && <div className="error-box mb-5 px-4 py-3 text-xs">{error}</div>}
      {notice && <div className="notice mb-5 px-4 py-3 text-xs">{notice}</div>}

      {loading && !project ? (
        <div className="panel p-10 text-center text-xs text-slate-500">Loading project…</div>
      ) : !project ? (
        <div className="panel">
          <div className="empty-state">
            <h3>Project not found</h3>
            <p>This project does not exist or belongs to another account.</p>
            <Link href="/" className="primary-btn mt-5">
              Back to dashboard
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          <section className="panel overflow-hidden">
            <div className="flex flex-wrap items-start gap-4 p-6">
              <div className="project-icon">
                <Rocket size={19} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl font-semibold tracking-tight">{project.name}</h1>
                  <span className={`status-pill ${statusClass(project.status)}`}>{project.status}</span>
                  <span className="tag text-[10px] text-slate-500">{project.private ? "Private" : "Public"}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                  <a href={project.url} target="_blank" rel="noreferrer" className="hover:text-violet-300">
                    {project.fullName} <ExternalLink size={11} className="inline" />
                  </a>
                  <span>· {project.defaultBranch}</span>
                  <span>· {project.sourceType === "zip" ? "ZIP import" : "GitHub"}</span>
                  <span>· connected {timeAgo(project.createdAt)}</span>
                </div>
              </div>
              <button className="primary-btn" disabled={busy} onClick={() => void deploy()}>
                <Rocket size={14} /> {busy ? "Deploying…" : "Deploy"}
              </button>
            </div>
          </section>

          <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
            <div className="space-y-5">
              <section className="panel overflow-hidden">
                <div className="panel-head">
                  <div>
                    <h2 className="panel-title">Deployments</h2>
                    <p className="panel-subtitle">Build history for this project</p>
                  </div>
                </div>
                {deployments.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-icon">
                      <Rocket size={22} />
                    </div>
                    <h3>No deployments yet</h3>
                    <p>Hit Deploy to queue the first build for this project.</p>
                  </div>
                ) : (
                  <div className="divide-y divide-white/[.06]">
                    {deployments.map((deployment) => (
                      <div key={deployment.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`status-pill ${statusClass(deployment.status)}`}>{deployment.status}</span>
                            <span className="truncate text-[10px] text-slate-500">{deployment.id}</span>
                          </div>
                          <div className="mt-1 text-[10px] text-slate-500">
                            {formatDateTime(deployment.createdAt)} · {timeAgo(deployment.createdAt)}
                          </div>
                          {deployment.error && <div className="mt-1 text-[10px] text-red-300">{deployment.error}</div>}
                        </div>
                        {deployment.url && (
                          <a href={deployment.url} target="_blank" rel="noreferrer" className="secondary-btn !px-3 !py-2">
                            <ExternalLink size={13} /> Open
                          </a>
                        )}
                        <button className="secondary-btn !px-3 !py-2" onClick={() => void openLogs(deployment)}>
                          <ScrollText size={13} /> Logs
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel p-5">
                <h2 className="text-xs font-semibold">Build settings</h2>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="field-label">Runtime</div>
                    <div className="mt-2 text-xs text-slate-300">{project.runtime}</div>
                  </div>
                  <div>
                    <div className="field-label">Root directory</div>
                    <div className="mt-2 text-xs text-slate-300">{project.rootDirectory || "/"}</div>
                  </div>
                  <div>
                    <div className="field-label">Build command</div>
                    <div className="mt-2 break-all font-mono text-[11px] text-slate-300">{project.buildCommand || "— (auto)"}</div>
                  </div>
                  <div>
                    <div className="field-label">Start command</div>
                    <div className="mt-2 break-all font-mono text-[11px] text-slate-300">{project.startCommand || "— (auto)"}</div>
                  </div>
                </div>
                <p className="mt-4 text-[10px] leading-5 text-slate-500">
                  Change commands and variables from the dashboard configuration panel.
                </p>
              </section>
            </div>

            <div className="space-y-5">
              <section className="panel p-5">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Globe2 size={15} className="text-violet-300" /> Custom domains
                </div>
                <p className="mt-2 text-[10px] leading-5 text-slate-500">
                  Domains stay pending until DNS verification is available on your runtime.
                </p>
                <div className="mt-3 flex gap-2">
                  <input
                    value={hostname}
                    onChange={(event) => setHostname(event.target.value)}
                    placeholder="app.yourdomain.com"
                    className="field-input"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") void addDomain();
                    }}
                  />
                  <button className="primary-btn shrink-0" disabled={domainBusy || !hostname.trim()} onClick={() => void addDomain()}>
                    <Plus size={14} /> {domainBusy ? "…" : "Add"}
                  </button>
                </div>
                {domains.length > 0 && (
                  <div className="mt-4 divide-y divide-white/[.06]">
                    {domains.map((domain) => (
                      <div key={domain.id} className="flex items-center gap-2 py-3">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold">{domain.hostname}</div>
                          <div className="mt-1 text-[10px] text-slate-500">
                            {domain.status} · added {timeAgo(domain.createdAt)}
                          </div>
                        </div>
                        <span className="status-pill status-wait">{domain.status}</span>
                        <button className="icon-btn" aria-label={`Remove ${domain.hostname}`} onClick={() => void removeDomain(domain)}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="panel p-5">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <KeyRound size={15} className="text-violet-300" /> Environment variables
                </div>
                {project.envKeys && project.envKeys.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {project.envKeys.map((key) => (
                      <span key={key} className="tag font-mono text-[10px] text-slate-300">
                        {key}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-[10px] text-slate-500">No environment variables set.</p>
                )}
                <p className="mt-3 text-[10px] text-slate-500">Values are write-only and encrypted at rest.</p>
              </section>

              <section className="panel p-5">
                <h2 className="text-xs font-semibold">Resources</h2>
                <div className="mt-3 space-y-2 text-[11px] text-slate-400">
                  <div className="flex justify-between">
                    <span>CPU</span>
                    <span className="text-slate-300">{project.cpuLimit === null ? "Plan default" : `${project.cpuLimit} cores`}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Memory</span>
                    <span className="text-slate-300">{project.memoryLimitMb === null ? "Plan default" : `${project.memoryLimitMb} MB`}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Disk</span>
                    <span className="text-slate-300">{project.diskLimitMb === null ? "Plan default" : `${project.diskLimitMb} MB`}</span>
                  </div>
                  {project.runtimeAppId && (
                    <div className="flex justify-between">
                      <span>Runtime app ID</span>
                      <span className="font-mono text-[10px] text-slate-300">{project.runtimeAppId}</span>
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {logs && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setLogs(null);
          }}
        >
          <div className="modal-card max-w-3xl">
            <div className="flex items-center justify-between border-b border-white/[.07] px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold">Deployment logs</h2>
                <p className="mt-1 text-[10px] text-slate-500">{logs.id}</p>
              </div>
              <button className="icon-btn" onClick={() => setLogs(null)}>
                <X size={16} />
              </button>
            </div>
            {logs.loading ? (
              <div className="p-10 text-center text-xs text-slate-500">Loading logs…</div>
            ) : logs.content ? (
              <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-words p-5 font-mono text-[10px] leading-5 text-slate-300">
                {logs.content}
              </pre>
            ) : (
              <div className="p-8 text-center text-xs text-slate-500">{logs.reason || "No logs available."}</div>
            )}
          </div>
        </div>
      )}
    </AppFrame>
  );
}
