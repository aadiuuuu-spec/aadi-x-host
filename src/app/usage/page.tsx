"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Boxes, Cpu, Database, Globe2, MemoryStick, RefreshCw, Rocket, Server } from "lucide-react";
import AppFrame from "@/components/AppFrame";

type UsagePayload = {
  plan: string;
  limits: {
    maxApps: number;
    maxCpu: number;
    maxMemoryMb: number;
    maxDiskMb: number;
    maxConcurrentBuilds: number;
  };
  usage: {
    projects: { used: number; limit: number };
    deployments: { total: number; last30Days: number };
    domains: { count: number };
    envVars: { count: number };
    resources: { cpu: number; memoryMb: number; diskMb: number };
  };
};

function Meter({ label, used, limit, unit, icon: Icon }: { label: string; used: number; limit: number; unit?: string; icon: typeof Boxes }) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div className="panel p-5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-slate-400">{label}</span>
        <span className="metric-icon">
          <Icon size={16} />
        </span>
      </div>
      <div className="mt-4 flex items-end gap-2">
        <span className="text-[24px] font-semibold tracking-tight">
          {used}
          {unit ? ` ${unit}` : ""}
        </span>
        <span className="mb-1 text-[10px] text-slate-500">/ {limit}{unit ? ` ${unit}` : ""}</span>
      </div>
      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[.06]">
        <div
          className="h-full rounded-full bg-gradient-to-r from-violet-400 to-cyan-300"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="mt-2 text-[10px] text-slate-500">{pct}% of plan allowance</div>
    </div>
  );
}

export default function UsagePage() {
  const [data, setData] = useState<UsagePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/usage", { cache: "no-store" });
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof payload.error === "string" ? payload.error : "Could not load usage.");
      setData(payload as UsagePayload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load usage.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AppFrame
      title="Usage & quotas"
      subtitle="Usage & quotas"
      actions={
        <button className="secondary-btn" onClick={() => void load()}>
          <RefreshCw size={13} /> Refresh
        </button>
      }
    >
      <div className="mb-7">
        <h1 className="text-2xl font-semibold tracking-tight">Usage &amp; quotas</h1>
        <p className="mt-2 text-xs text-slate-500">
          What your workspace is using against the limits of your plan.
        </p>
      </div>

      {error && <div className="error-box mb-5 px-4 py-3 text-xs">{error}</div>}

      {loading && !data ? (
        <div className="panel p-10 text-center text-xs text-slate-500">Loading usage…</div>
      ) : data ? (
        <div className="space-y-5">
          <div className="panel flex flex-wrap items-center justify-between gap-3 p-5">
            <div className="flex items-center gap-3">
              <div className="service-icon">
                <Server size={17} />
              </div>
              <div>
                <div className="text-xs font-semibold capitalize">{data.plan} plan</div>
                <div className="mt-1 text-[10px] text-slate-500">
                  {data.limits.maxConcurrentBuilds} concurrent build{data.limits.maxConcurrentBuilds === 1 ? "" : "s"} ·{" "}
                  {data.limits.maxCpu} CPU · {data.limits.maxMemoryMb} MB RAM · {data.limits.maxDiskMb} MB disk per app
                </div>
              </div>
            </div>
            <Link href="/" className="secondary-btn">
              <Boxes size={13} /> Manage projects
            </Link>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Meter label="Projects" used={data.usage.projects.used} limit={data.usage.projects.limit} icon={Boxes} />
            <Meter label="CPU allocated" used={data.usage.resources.cpu} limit={data.limits.maxCpu} unit="cores" icon={Cpu} />
            <Meter label="Memory allocated" used={data.usage.resources.memoryMb} limit={data.limits.maxMemoryMb} unit="MB" icon={MemoryStick} />
            <Meter label="Disk allocated" used={data.usage.resources.diskMb} limit={data.limits.maxDiskMb} unit="MB" icon={Database} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="panel p-5">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Rocket size={15} className="text-violet-300" /> Deployments
              </div>
              <div className="mt-4 text-2xl font-semibold tracking-tight">{data.usage.deployments.total}</div>
              <div className="mt-1 text-[10px] text-slate-500">
                {data.usage.deployments.last30Days} in the last 30 days
              </div>
              <Link href="/deployments" className="secondary-btn mt-4">
                View deployments
              </Link>
            </div>
            <div className="panel p-5">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Globe2 size={15} className="text-violet-300" /> Custom domains
              </div>
              <div className="mt-4 text-2xl font-semibold tracking-tight">{data.usage.domains.count}</div>
              <div className="mt-1 text-[10px] text-slate-500">Up to 5 per project</div>
            </div>
            <div className="panel p-5">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Database size={15} className="text-violet-300" /> Environment variables
              </div>
              <div className="mt-4 text-2xl font-semibold tracking-tight">{data.usage.envVars.count}</div>
              <div className="mt-1 text-[10px] text-slate-500">Encrypted at rest, keys only shown</div>
            </div>
          </div>
        </div>
      ) : null}
    </AppFrame>
  );
}
