import { readFileSync } from "node:fs";

export type PgSslConfig = false | { rejectUnauthorized: true; ca?: string };

function readCaCertificate(env: NodeJS.ProcessEnv): string | undefined {
  const inline = env.DATABASE_SSL_CA?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const caPath = env.DATABASE_SSL_CA_PATH?.trim();
  if (caPath) return readFileSync(caPath, "utf8");
  return undefined;
}

function sslModeFromUrl(connectionString: string): string | null {
  try {
    return new URL(connectionString).searchParams.get("sslmode");
  } catch {
    const match = connectionString.match(/[?&]sslmode=([^&#]+)/i);
    return match ? decodeURIComponent(match[1]) : null;
  }
}

function isLocalHost(connectionString: string): boolean {
  return /(?:^|[@/])(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|\?|$)/i.test(connectionString);
}

// PostgreSQL TLS policy:
// - sslmode=disable / DATABASE_SSL_MODE=disable is the only explicit opt-out.
// - Production connections to non-local hosts use TLS with full certificate
//   and hostname verification (rejectUnauthorized: true).
// - Local development connections keep working without TLS unless sslmode is
//   explicitly provided in the URL.
// - DATABASE_SSL_CA / DATABASE_SSL_CA_PATH can supply a private CA bundle.
export function pgSslOption(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env,
): PgSslConfig | undefined {
  const urlMode = sslModeFromUrl(connectionString);
  const mode = (env.DATABASE_SSL_MODE?.trim() || urlMode || "").toLowerCase();

  if (mode === "disable" || mode === "off" || mode === "false") return false;

  const local = isLocalHost(connectionString);
  const productionRemote = env.NODE_ENV === "production" && !local;
  const explicitTls = Boolean(urlMode) || Boolean(env.DATABASE_SSL_MODE?.trim()) || productionRemote;

  if (!explicitTls) return undefined;

  const ca = readCaCertificate(env);
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
}

// `pg` re-parses sslmode from the connection string and lets it override an
// explicit `ssl` option (sslmode=require downgrades to rejectUnauthorized:false).
// Remove sslmode from the URL so the verified TLS config passed to Pool wins.
export function connectionStringWithoutSslMode(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    if (!url.searchParams.has("sslmode")) return connectionString;
    url.searchParams.delete("sslmode");
    return url.toString();
  } catch {
    return connectionString
      .replace(/([?&])sslmode=[^&#]*&?/i, (_match, prefix: string) => (prefix === "?" ? "?" : "&"))
      .replace(/[?&]$/, "");
  }
}
