"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity as ActivityIcon,
  Globe2,
  Rocket,
  Settings2,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import AppFrame from "@/components/AppFrame";
import { formatDateTime, timeAgo } from "@/lib/format";

type ActivityEvent = {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
};

const ACTION_LABEL: Record<string, string> = {
  "auth.login": "Signed in with GitHub",
  "github.disconnected": "Disconnected GitHub",
  "project.created": "Project connected",
  "project.imported": "Imported projects from this browser",
  "project.updated": "Project settings updated",
  "project.deleted": "Project removed",
  "project.env.updated": "Environment variables updated",
  "project.app.created": "Application provisioned on runtime",
  "project.app.deleted": "Application removed from runtime",
  "project.app.action": "Application start / stop / restart",
  "project.deployment.queued": "Deployment queued",
  "domain.added": "Custom domain added",
  "domain.removed": "Custom domain removed",
  "bot.created": "Bot added to hosting queue",
  "bot.updated": "Bot hosting entry updated",
  "bot.removed": "Bot removed from hosting",
  "bot.token.viewed": "Bot token copied",
};

const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "project", label: "Projects" },
  { value: "deployment", label: "Deployments" },
  { value: "domain", label: "Domains" },
  { value: "bot", label: "Bots" },
];

function metaDetail(meta: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof meta.repo === "string" && meta.repo) parts.push(meta.repo);
  if (typeof meta.hostname === "string" && meta.hostname) parts.push(meta.hostname);
  if (typeof meta.login === "string" && meta.login) parts.push("@" + meta.login);
  if (Array.isArray(meta.keys)) parts.push(`${meta.keys.length} variable${meta.keys.length === 1 ? "" : "s"}`);
  if (typeof meta.imported === "number") parts.push(`${meta.imported} imported`);
  if (typeof meta.action === "string" && meta.action) parts.push(meta.action);
  if (typeof meta.runtimeDeploymentId === "string" && meta.runtimeDeploymentId) parts.push(meta.runtimeDeploymentId);
  if (typeof meta.runtimeAppId === "string" && meta.runtimeAppId) parts.push(meta.runtimeAppId);
  return parts.join(" · ");
}

export default function ActivityPage() {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    async (offset: number, replace: boolean) => {
      if (replace) setLoading(true);
      else setLoadingMore(true);
      setError("");
      try {
        const params = new URLSearchParams({ limit: "40", offset: String(offset) });
        if (filter) params.set("type", filter);
        const response = await fetch(`/api/activity?${params.toString()}`, { cache: "no-store" });
        if (response.status === 401) {
          window.location.href = "/login";
          return;
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not load activity.");
        const next: ActivityEvent[] = Array.isArray(data.events) ? data.events : [];
        setEvents((prev) => (replace ? next : [...prev, ...next]));
        setTotal(typeof data.total === "number" ? data.total : 0);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not load activity.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [filter],
  );

  useEffect(() => {
    void load(0, true);
  }, [load]);

  return (
    <AppFrame
      title="Activity"
      subtitle="Activity"
      actions={
        <button className="secondary-btn" onClick={() => void load(0, true)}>
          <RefreshCw size={13} /> Refresh
        </button>
      }
    >
      <div className="mb-7 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Activity</h1>
          <p className="mt-2 text-xs text-slate-500">
            Every project, deployment and domain change in your workspace{total ? ` · ${total} event${total === 1 ? "" : "s"}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((item) => (
            <button
              key={item.value || "all"}
              onClick={() => setFilter(item.value)}
              className={item.value === filter ? "source-tab source-tab-active !px-4 !py-2" : "source-tab !px-4 !py-2"}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="error-box mb-5 px-4 py-3 text-xs">{error}</div>}

      {loading ? (
        <div className="panel p-10 text-center text-xs text-slate-500">Loading activity…</div>
      ) : events.length === 0 ? (
        <div className="panel">
          <div className="empty-state">
            <div className="empty-icon">
              <ActivityIcon size={22} />
            </div>
            <h3>Nothing here yet</h3>
            <p>Project imports, deployments and domain changes will show up here as they happen.</p>
            <Link href="/" className="primary-btn mt-5">
              Open dashboard
            </Link>
          </div>
        </div>
      ) : (
        <div className="panel overflow-hidden">
          <div className="divide-y divide-white/[.06]">
            {events.map((event) => {
              const Icon =
                event.resourceType === "deployment"
                  ? Rocket
                  : event.resourceType === "domain"
                    ? Globe2
                    : event.resourceType === "user"
                      ? ShieldCheck
                      : Settings2;
              const detail = metaDetail(event.meta || {});
              return (
                <div key={event.id} className="flex items-start gap-3 px-5 py-4">
                  <div className="service-icon">
                    <Icon size={16} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold">{ACTION_LABEL[event.action] || event.action}</div>
                    <div className="mt-1 truncate text-[10px] text-slate-500">
                      {detail || event.resourceType}
                      {event.resourceId ? ` · ${event.resourceId}` : ""}
                    </div>
                  </div>
                  <div className="text-right text-[10px] text-slate-500" title={formatDateTime(event.createdAt)}>
                    {timeAgo(event.createdAt)}
                  </div>
                </div>
              );
            })}
          </div>
          {events.length < total && (
            <div className="border-t border-white/[.06] p-4 text-center">
              <button className="secondary-btn" disabled={loadingMore} onClick={() => void load(events.length, false)}>
                {loadingMore ? "Loading…" : `Load more (${events.length} of ${total})`}
              </button>
            </div>
          )}
        </div>
      )}
    </AppFrame>
  );
}
