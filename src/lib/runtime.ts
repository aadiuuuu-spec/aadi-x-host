import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { jsonError } from "@/lib/errors";

export type RuntimeResult = { ok: boolean; status: number; json: unknown; text: string };

export function hostedRuntimeEnabled(): boolean {
  return process.env.HOSTED_RUNTIME_ENABLED === "true";
}

export function runtimeConfig(): { base: string; token: string } | null {
  const base = process.env.RUNTIME_API_URL?.trim().replace(/\/+$/, "");
  const token = process.env.RUNTIME_API_TOKEN;
  if (!base || !token) return null;
  return { base, token };
}

export type RuntimeCall = {
  method: string;
  // Path segments already encoded and joined with "/", relative to RUNTIME_API_URL.
  path: string;
  tenantId: string;
  body?: unknown;
  query?: URLSearchParams;
  idempotencyKey?: string;
  githubToken?: string;
  timeoutMs?: number;
};

// Single server-side gateway to the hosting runtime. Builds every header from
// scratch: the tenant id always comes from the session user, never the client.
export async function callRuntime(call: RuntimeCall): Promise<RuntimeResult> {
  const config = runtimeConfig();
  if (!config) {
    return {
      ok: false,
      status: 503,
      json: { error: "Hosting backend is not configured yet." },
      text: "",
    };
  }
  const target = new URL(`${config.base}/${call.path}`);
  if (call.query) {
    call.query.forEach((value, key) => target.searchParams.append(key, value));
  }

  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Bearer ${config.token}`,
    "X-Request-Source": "aadi-x-host",
    "X-Aadi-Tenant-Id": call.tenantId,
    "X-Request-Id": randomUUID(),
  });
  if (call.body !== undefined) headers.set("Content-Type", "application/json");
  if (call.idempotencyKey) headers.set("Idempotency-Key", call.idempotencyKey);
  if (call.githubToken) headers.set("X-Source-GitHub-Token", call.githubToken);

  const timeoutMs = call.timeoutMs ?? 25_000;
  try {
    const response = await fetch(target, {
      method: call.method,
      headers,
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { ok: response.ok, status: response.status, json, text };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    const message = timedOut
      ? `The hosting backend did not respond within ${Math.round(timeoutMs / 1000)} seconds.`
      : "Could not reach the hosting backend. Check its URL, TLS certificate and network access.";
    return { ok: false, status: 502, json: { error: message }, text: "" };
  }
}

// Locked error contract (D2): {"error":"string"}. Upstream objects are
// flattened so the browser can never receive [object Object].
export function extractRuntimeError(payload: unknown, fallback = "Hosting request failed."): string {
  if (typeof payload === "string" && payload.trim()) return payload.trim().slice(0, 500);
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const error = record.error;
    if (typeof error === "string" && error.trim()) return error.trim().slice(0, 500);
    if (error && typeof error === "object") {
      const nested = error as Record<string, unknown>;
      if (typeof nested.message === "string" && nested.message.trim()) return nested.message.trim().slice(0, 500);
    }
    if (typeof record.message === "string" && record.message.trim()) return record.message.trim().slice(0, 500);
  }
  return fallback;
}

export function runtimeErrorResponse(result: RuntimeResult, fallback: string): NextResponse {
  // Preserve upstream 4xx and 5xx codes from the contract (400/404/409/429/
  // 500/503). 502 is reserved for "proxy could not reach the runtime".
  let status = result.status >= 400 && result.status <= 599 ? result.status : 502;
  // The runtime's own 401/403 means our service credential is wrong. Never
  // surface that as 401 to the browser — the UI treats 401 as "sign in again".
  if (status === 401 || status === 403) status = 502;
  return jsonError(extractRuntimeError(result.json ?? result.text, fallback), status);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const SENSITIVE_KEYS: Record<string, true> = {
  environment: true,
  env: true,
  access_token: true,
  accessToken: true,
  access_token_enc: true,
  refresh_token: true,
  refreshToken: true,
  value_enc: true,
  client_secret: true,
  secret: true,
  token: true,
};

// Drops secret-bearing fields (env values, tokens) from any runtime payload
// before it is returned to the browser. Values are dropped regardless of type.
export function scrubSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubSecrets);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (SENSITIVE_KEYS[key]) continue;
    out[key] = scrubSecrets(inner);
  }
  return out;
}

export function scrubSecretsInText(text: string, secrets: string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) out = out.split(secret).join("[redacted]");
  }
  out = out.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[redacted]");
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]");
  return out;
}

export function scrubLogsPayload(payload: unknown, secrets: string[]): unknown {
  if (!isPlainObject(payload)) return payload;
  const logs = payload.logs;
  if (Array.isArray(logs)) {
    return {
      ...payload,
      logs: logs.map((line) => (typeof line === "string" ? scrubSecretsInText(line, secrets) : line)),
    };
  }
  return payload;
}
