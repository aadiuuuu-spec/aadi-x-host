"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  GitBranch,
  Plus,
  RefreshCw,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import AppFrame from "@/components/AppFrame";
import { formatDateTime, timeAgo } from "@/lib/format";

type BotStatus = "queued" | "deploying" | "running" | "stopped" | "failed";

type HostedBot = {
  id: string;
  name: string;
  purpose: string;
  sourceType: "repo" | "zip" | "none";
  repoUrl: string;
  zipName: string | null;
  zipSize: number | null;
  status: BotStatus;
  statusNote: string;
  tokenHint: string;
  deployedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type Slots = { used: number; max: number; free: number };

const STATUS_LABEL: Record<BotStatus, string> = {
  queued: "Queued",
  deploying: "Deploying",
  running: "Running",
  stopped: "Stopped",
  failed: "Failed",
};

function pillClass(status: BotStatus): string {
  if (status === "running") return "status-pill status-live";
  if (status === "queued" || status === "deploying") return "status-pill status-wait";
  if (status === "failed") return "status-pill border border-red-400/20 bg-red-500/10 text-red-300";
  return "status-pill status-idle";
}

function formatSize(bytes: number | null): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function BotsPage() {
  const [bots, setBots] = useState<HostedBot[]>([]);
  const [slots, setSlots] = useState<Slots | null>(null);
  const [loading, setLoading] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [purpose, setPurpose] = useState("");
  const [sourceTab, setSourceTab] = useState<"repo" | "zip" | "none">("repo");
  const [repoUrl, setRepoUrl] = useState("");
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [drafts, setDrafts] = useState<Record<string, { status: BotStatus; note: string }>>({});
  const [rowBusy, setRowBusy] = useState<string>("");
  const [copied, setCopied] = useState<string>("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/bots", { cache: "no-store" });
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (response.status === 403) {
        setBlocked(true);
        return;
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not load bots.");
      const list: HostedBot[] = Array.isArray(data.bots) ? data.bots : [];
      setBots(list);
      setSlots(data.slots || null);
      const next: Record<string, { status: BotStatus; note: string }> = {};
      for (const bot of list) next[bot.id] = { status: bot.status, note: bot.statusNote };
      setDrafts(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load bots.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setName("");
    setPurpose("");
    setRepoUrl("");
    setZipFile(null);
    setToken("");
    setShowToken(false);
    setSourceTab("repo");
    setFormError("");
    if (fileRef.current) fileRef.current.value = "";
  }

  async function submitBot() {
    setFormError("");
    if (!name.trim()) {
      setFormError("Give the bot a name first.");
      return;
    }
    if (!token.trim()) {
      setFormError("Paste the Telegram bot token.");
      return;
    }
    if (sourceTab === "repo" && !repoUrl.trim()) {
      setFormError("Paste the GitHub repo link, or switch the source to ZIP / None.");
      return;
    }
    if (sourceTab === "zip" && !zipFile) {
      setFormError("Choose a ZIP file, or switch the source to repo link / None.");
      return;
    }
    setSaving(true);
    try {
      const body = new FormData();
      body.set("name", name.trim());
      body.set("purpose", purpose.trim());
      body.set("token", token.trim());
      if (sourceTab === "repo") body.set("repoUrl", repoUrl.trim());
      if (sourceTab === "zip" && zipFile) body.set("zip", zipFile);
      const response = await fetch("/api/bots", { method: "POST", body });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not add the bot.");
      resetForm();
      setFormOpen(false);
      setNotice(`${name.trim()} added to the hosting queue.`);
      await load();
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not add the bot.");
    } finally {
      setSaving(false);
    }
  }

  async function saveRow(bot: HostedBot) {
    const draft = drafts[bot.id];
    if (!draft) return;
    setRowBusy(bot.id);
    setError("");
    try {
      const response = await fetch(`/api/bots/${bot.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: draft.status, statusNote: draft.note }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not update the bot.");
      setNotice(`${bot.name} updated.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the bot.");
    } finally {
      setRowBusy("");
    }
  }

  async function removeRow(bot: HostedBot) {
    if (!window.confirm(`Remove ${bot.name} from the panel? This frees a slot.`)) return;
    setRowBusy(bot.id);
    setError("");
    try {
      const response = await fetch(`/api/bots/${bot.id}`, { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not remove the bot.");
      setNotice(`${bot.name} removed.`);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the bot.");
    } finally {
      setRowBusy("");
    }
  }

  async function copyToken(bot: HostedBot) {
    setRowBusy(bot.id);
    setError("");
    try {
      const response = await fetch(`/api/bots/${bot.id}/token`, { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not read the token.");
      const value = typeof data.token === "string" ? data.token : "";
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else window.prompt("Bot token", value);
      setCopied(bot.id);
      window.setTimeout(() => setCopied((current) => (current === bot.id ? "" : current)), 1800);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not read the token.");
    } finally {
      setRowBusy("");
    }
  }

  const runningCount = bots.filter((bot) => bot.status === "running").length;
  const waitingCount = bots.filter((bot) => bot.status === "queued" || bot.status === "deploying").length;
  const slotsFull = slots ? slots.free <= 0 : false;

  return (
    <AppFrame
      title="Bot hosting"
      subtitle="Bot hosting"
      actions={
        <button className="secondary-btn" onClick={() => void load()}>
          <RefreshCw size={13} /> Refresh
        </button>
      }
    >
      {blocked ? (
        <div className="panel p-8 text-center">
          <div className="mx-auto empty-icon">
            <Bot size={22} />
          </div>
          <h2 className="mt-4 text-sm font-semibold">Bot hosting panel is not enabled for this account</h2>
          <p className="mx-auto mt-2 max-w-md text-[11px] leading-6 text-slate-500">
            Sign in with the owner GitHub account (or set BOT_PANEL_OWNERS in the project settings) to use this panel.
          </p>
        </div>
      ) : (
        <>
          <div className="mb-7 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Telegram bot hosting</h1>
              <p className="mt-2 max-w-2xl text-xs leading-6 text-slate-500">
                Add a bot here, deploy it from the hosting side, then keep its status up to date. Each bot gets its own
                deploy slot with 24/7 keepalive.
              </p>
            </div>
            <button
              className="primary-btn"
              disabled={slotsFull}
              onClick={() => {
                resetForm();
                setFormOpen(true);
              }}
              style={slotsFull ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
            >
              <Plus size={14} /> {slotsFull ? "Slots full" : "Add bot"}
            </button>
          </div>

          {notice ? (
            <div className="notice mb-4 flex items-center justify-between gap-3 px-4 py-3 text-[11px]">
              <span>{notice}</span>
              <button onClick={() => setNotice("")} aria-label="Dismiss">
                <X size={13} />
              </button>
            </div>
          ) : null}
          {error ? <div className="error-box mb-4 px-4 py-3 text-[11px]">{error}</div> : null}

          <div className="mb-6 grid gap-4 sm:grid-cols-3">
            <div className="metric-card">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-[.18em] text-slate-500">Slots</span>
                <div className="metric-icon">
                  <Bot size={16} />
                </div>
              </div>
              <div className="mt-3 text-2xl font-semibold">
                {slots ? slots.used : "—"}
                <span className="text-sm text-slate-500"> / {slots ? slots.max : "—"}</span>
              </div>
              <div className="mt-1 text-[10px] text-slate-500">
                {slots ? (slots.free > 0 ? `${slots.free} free` : "All slots in use") : "Loading"}
              </div>
            </div>
            <div className="metric-card">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-[.18em] text-slate-500">Running</span>
                <span className="pulse-dot" />
              </div>
              <div className="mt-3 text-2xl font-semibold">{runningCount}</div>
              <div className="mt-1 text-[10px] text-slate-500">Live on the hosting side</div>
            </div>
            <div className="metric-card">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase tracking-[.18em] text-slate-500">Waiting</span>
                <UploadCloud size={16} className="text-amber-300" />
              </div>
              <div className="mt-3 text-2xl font-semibold">{waitingCount}</div>
              <div className="mt-1 text-[10px] text-slate-500">Queued for deploy</div>
            </div>
          </div>

          {loading ? (
            <div className="panel empty-state">
              <div className="empty-icon">
                <RefreshCw size={20} className="animate-spin" />
              </div>
              <h3>Loading bots</h3>
              <p>Checking your hosting slots…</p>
            </div>
          ) : bots.length === 0 ? (
            <div className="panel empty-state">
              <div className="empty-icon">
                <Bot size={22} />
              </div>
              <h3>No bots submitted yet</h3>
              <p>
                Add your first bot: name, source (GitHub link or ZIP) and the bot token from @BotFather. It lands in the
                queue and gets deployed from the hosting side.
              </p>
              <button className="primary-btn mt-5" onClick={() => setFormOpen(true)}>
                <Plus size={14} /> Add your first bot
              </button>
            </div>
          ) : (
            <div className="grid gap-4">
              {bots.map((bot) => {
                const draft = drafts[bot.id] || { status: bot.status, note: bot.statusNote };
                const dirty = draft.status !== bot.status || draft.note !== bot.statusNote;
                const busy = rowBusy === bot.id;
                return (
                  <div key={bot.id} className="project-card">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="project-icon">
                          <Bot size={18} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-semibold">{bot.name}</span>
                            <span className={pillClass(bot.status)}>{STATUS_LABEL[bot.status]}</span>
                            <span className="tag font-mono text-[10px] text-slate-400">{bot.tokenHint}</span>
                          </div>
                          {bot.purpose ? <p className="mt-1 text-[11px] leading-5 text-slate-400">{bot.purpose}</p> : null}
                          <div className="mt-2 flex flex-wrap items-center gap-3 text-[10px] text-slate-500">
                            {bot.sourceType === "repo" ? (
                              <a
                                href={bot.repoUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center gap-1 text-violet-300 hover:text-violet-200"
                              >
                                <GitBranch size={12} /> {bot.repoUrl.replace(/^https:\/\//, "")}
                              </a>
                            ) : bot.sourceType === "zip" ? (
                              <span className="flex items-center gap-2">
                                <FileArchive size={12} /> {bot.zipName || "source.zip"}
                                {bot.zipSize ? <span className="text-slate-600">{formatSize(bot.zipSize)}</span> : null}
                                <a
                                  href={`/api/bots/${bot.id}/download`}
                                  className="flex items-center gap-1 text-violet-300 hover:text-violet-200"
                                >
                                  <Download size={12} /> Download
                                </a>
                              </span>
                            ) : (
                              <span>No source attached</span>
                            )}
                            <span>Added {timeAgo(bot.createdAt)}</span>
                            {bot.deployedAt ? <span>Deployed {formatDateTime(bot.deployedAt)}</span> : null}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button className="secondary-btn" disabled={busy} onClick={() => void copyToken(bot)}>
                          {copied === bot.id ? <Check size={13} /> : <Copy size={13} />}
                          {copied === bot.id ? "Copied" : "Copy token"}
                        </button>
                        <button
                          className="secondary-btn"
                          disabled={busy}
                          onClick={() => void removeRow(bot)}
                          style={{ color: "#fca5a5" }}
                        >
                          <Trash2 size={13} /> Remove
                        </button>
                      </div>
                    </div>

                    <div className="mt-4 grid gap-3 border-t border-white/[.055] pt-4 md:grid-cols-[180px_1fr_auto]">
                      <div>
                        <label className="field-label mb-1.5">Status</label>
                        <select
                          className="field-input"
                          value={draft.status}
                          onChange={(event) =>
                            setDrafts((current) => ({
                              ...current,
                              [bot.id]: { ...draft, status: event.target.value as BotStatus },
                            }))
                          }
                        >
                          {(Object.keys(STATUS_LABEL) as BotStatus[]).map((value) => (
                            <option key={value} value={value}>
                              {STATUS_LABEL[value]}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="field-label mb-1.5">Note (live URL, username, last deploy info…)</label>
                        <input
                          className="field-input"
                          value={draft.note}
                          placeholder="Optional"
                          onChange={(event) =>
                            setDrafts((current) => ({
                              ...current,
                              [bot.id]: { ...draft, note: event.target.value },
                            }))
                          }
                        />
                      </div>
                      <div className="flex items-end">
                        <button className="primary-btn" disabled={busy || !dirty} onClick={() => void saveRow(bot)}>
                          {busy ? <RefreshCw size={13} className="animate-spin" /> : <Check size={13} />} Save
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {formOpen ? (
        <div className="modal-backdrop" onClick={() => !saving && setFormOpen(false)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <div>
                <div className="panel-title">Add a bot</div>
                <div className="panel-subtitle">It goes into the queue, then gets deployed from the hosting side.</div>
              </div>
              <button className="icon-btn" onClick={() => !saving && setFormOpen(false)} aria-label="Close">
                <X size={15} />
              </button>
            </div>
            <div className="grid gap-4 p-5">
              {formError ? <div className="error-box px-3 py-2.5 text-[11px]">{formError}</div> : null}

              <div>
                <label className="field-label mb-1.5">Bot name</label>
                <input
                  className="field-input"
                  value={name}
                  maxLength={60}
                  placeholder="e.g. Aadi Downloader Bot"
                  onChange={(event) => setName(event.target.value)}
                />
              </div>

              <div>
                <label className="field-label mb-1.5">What does it do? (optional)</label>
                <input
                  className="field-input"
                  value={purpose}
                  maxLength={300}
                  placeholder="Short description"
                  onChange={(event) => setPurpose(event.target.value)}
                />
              </div>

              <div>
                <label className="field-label mb-1.5">Source code</label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    className={`source-tab ${sourceTab === "repo" ? "source-tab-active" : ""}`}
                    onClick={() => setSourceTab("repo")}
                  >
                    <GitBranch size={14} /> Repo link
                  </button>
                  <button
                    type="button"
                    className={`source-tab ${sourceTab === "zip" ? "source-tab-active" : ""}`}
                    onClick={() => setSourceTab("zip")}
                  >
                    <FileArchive size={14} /> Upload ZIP
                  </button>
                  <button
                    type="button"
                    className={`source-tab ${sourceTab === "none" ? "source-tab-active" : ""}`}
                    onClick={() => setSourceTab("none")}
                  >
                    None
                  </button>
                </div>
                {sourceTab === "repo" ? (
                  <input
                    className="field-input mt-2"
                    value={repoUrl}
                    placeholder="https://github.com/owner/repo"
                    onChange={(event) => setRepoUrl(event.target.value)}
                  />
                ) : null}
                {sourceTab === "zip" ? (
                  <div className="mt-2">
                    <input
                      ref={fileRef}
                      type="file"
                      accept=".zip,application/zip"
                      className="hidden"
                      onChange={(event) => setZipFile(event.target.files?.[0] || null)}
                    />
                    <button type="button" className="secondary-btn w-full" onClick={() => fileRef.current?.click()}>
                      <UploadCloud size={14} /> {zipFile ? zipFile.name : "Choose a ZIP (max 4 MB)"}
                    </button>
                  </div>
                ) : null}
                {sourceTab === "none" ? (
                  <p className="mt-2 text-[10px] leading-5 text-slate-500">
                    No source attached — just the bot details and token. Good when the code already lives on the hosting
                    side.
                  </p>
                ) : null}
              </div>

              <div>
                <label className="field-label mb-1.5">Telegram bot token (from @BotFather)</label>
                <div className="flex gap-2">
                  <input
                    className="field-input font-mono"
                    type={showToken ? "text" : "password"}
                    value={token}
                    placeholder="123456789:AA…"
                    autoComplete="off"
                    onChange={(event) => setToken(event.target.value)}
                  />
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => setShowToken((value) => !value)}
                    aria-label={showToken ? "Hide token" : "Show token"}
                  >
                    {showToken ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                <p className="mt-1.5 text-[10px] text-slate-600">
                  Stored encrypted in your database and never shown in lists.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button className="secondary-btn" disabled={saving} onClick={() => setFormOpen(false)}>
                  Cancel
                </button>
                <button className="primary-btn" disabled={saving} onClick={() => void submitBot()}>
                  {saving ? <RefreshCw size={13} className="animate-spin" /> : <Plus size={13} />} Add to queue
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </AppFrame>
  );
}
