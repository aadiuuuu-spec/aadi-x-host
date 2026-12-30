"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, RefreshCw, Rocket, ScrollText, X } from "lucide-react";
import AppFrame from "@/components/AppFrame";
import { formatDateTime, timeAgo } from "@/lib/format";

type Deployment = {
  id: string;
  projectId: string;
  projectName: string;
  repoFullName: string;
  status: string;
  url: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

type LogState = {
  id: string;
  label: string;
  content: string | null;
  reason: string | null;
  loading: boolean;
};

function statusClass(status: string): string {
  const value = status.toLowerCase();
  if (value === "running" || value === "success" || value === "succeeded" || value === "ready" || value === "deployed") {
    return "status-live";
  }
  if (value === "failed" || value === "error" || value === "crashed") return "status-wait";
  return "status-idle";
}

export default function DeploymentsPage() {
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<LogState | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/deployments?limit=50", { cache: "no-store" });
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not load deployments.");
      setDeployments(Array.isArray(data.deployments) ? data.deployments : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load deployments.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function openLogs(deployment: Deployment) {
    setLogs({ id: deployment.id, label: deployment.projectName, content: null, reason: null, loading: true });
    try {
      const response = await fetch(`/api/deployments/${encodeURIComponent(deployment.id)}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not load logs.");
      const lines: string[] = Array.isArray(data.logs) ? data.logs : [];
      setLogs({
        id: deployment.id,
        label: deployment.projectName,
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
        label: deployment.projectName,
        content: null,
        reason: cause instanceof Error ? cause.message : "Could not load logs.",
        loading: false,
      });
    }
  }

  return (
    <AppFrame
      title="Deployments"
      subtitle="Deployments"
      actions={
        <button className="secondary-btn" onClick={() => void load()}>
          <RefreshCw size={13} /> Refresh
        </button>
      }
    >
      <div className="mb-7">
        <h1 className="text-2xl font-semibold tracking-tight">Deployments</h1>
        <p className="mt-2 text-xs text-slate-500">Every deployment recorded for your projects, newest first.</p>
      </div>

      {error && <div className="error-box mb-5 px-4 py-3 text-xs">{error}</div>}

      {loading ? (
        <div className="panel p-10 text-center text-xs text-slate-500">Loading deployments…</div>
      ) : deployments.length === 0 ? (
        <div className="panel">
          <div className="empty-state">
            <div className="empty-icon">
              <Rocket size={22} />
            </div>
            <h3>No deployments yet</h3>
            <p>Deploy a project from the dashboard and its build history will appear here.</p>
            <Link href="/" className="primary-btn mt-5">
              Open dashboard
            </Link>
          </div>
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className="divide-y divide-white/[.06]">
            {deployments.map((deployment) => (
              <div key={deployment.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="project-icon">
                  <Rocket size={17} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/projects/${deployment.projectId}`} className="truncate text-xs font-semibold hover:text-violet-300">
                      {deployment.projectName}
                    </Link>
                    <span className={`status-pill ${statusClass(deployment.status)}`}>{deployment.status}</span>
                  </div>
                  <div className="mt-1 truncate text-[10px] text-slate-500">
                    {deployment.id} · {timeAgo(deployment.createdAt)} · {formatDateTime(deployment.createdAt)}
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
                <h2 className="text-sm font-semibold">{logs.label} · Deployment logs</h2>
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
