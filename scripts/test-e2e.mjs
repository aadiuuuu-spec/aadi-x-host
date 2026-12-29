#!/usr/bin/env node
// End-to-end contract tests for Aadi X Host Phases 1-3.
//
// Requires:
//   - a migrated PostgreSQL database (DATABASE_URL)
//   - a production build (npm run build)
// Starts its own mock GitHub OAuth/API server, stub runtime and Next server.
//
// Safety: only wipes rows when DATABASE_URL is local, or when
// E2E_ALLOW_DB_RESET=1 is explicitly set.
import http from "node:http";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { zipSync, strToU8 } from "fflate";
import { createMockRuntime } from "./mock-runtime.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error("DATABASE_URL is required (point it at a migrated test database).");
  process.exit(1);
}
const isLocalDb = /(?:^|@|\/\/)(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/)/.test(databaseUrl);
if (!isLocalDb && process.env.E2E_ALLOW_DB_RESET !== "1") {
  console.error("Refusing to reset a non-local database. Set E2E_ALLOW_DB_RESET=1 to confirm.");
  process.exit(1);
}
if (!existsSync(path.join(root, ".next", "BUILD_ID"))) {
  console.error("No production build found. Run `npm run build` first.");
  process.exit(1);
}

const AUTH_SECRET = crypto.randomBytes(32).toString("hex");
const SECRETS_KEY = crypto.randomBytes(32).toString("base64");
const RUNTIME_TOKEN = "runtime-test-token-1234567890";
const GITHUB_CLIENT_ID = "test-client-id";
const GITHUB_CLIENT_SECRET = "test-client-secret";

const results = [];
function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  results.push({ name, ok, detail });
  if (!ok) console.log(`FAIL  ${name}${detail ? ` :: ${detail}` : ""}`);
  return ok;
}
function section(title) {
  console.log(`\n== ${title} ==`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

// ---------------------------------------------------------------------------
// Mock GitHub OAuth + REST API
// ---------------------------------------------------------------------------
function createMockGitHub() {
  const accounts = {
    "code-alice": {
      token: "gho_alice_test_token_1234567890",
      user: { id: 1001, login: "alice", name: "Alice", avatar_url: "https://example.invalid/alice.png" },
    },
    "code-bob": {
      token: "gho_bob_test_token_0987654321",
      user: { id: 1002, login: "bob", name: "Bob", avatar_url: "https://example.invalid/bob.png" },
    },
  };
  const tokenToUser = new Map(Object.values(accounts).map((entry) => [entry.token, entry.user]));
  const codeToAccount = new Map(Object.entries(accounts));
  const repos = new Map();
  let repoId = 100;
  let shaSeq = 0;

  function addRepo(owner, name, isPrivate = true) {
    const fullName = `${owner}/${name}`;
    const repo = {
      id: (repoId += 1),
      full_name: fullName,
      name,
      private: isPrivate,
      default_branch: "main",
      html_url: `https://github.com/${fullName}`,
      updated_at: new Date().toISOString(),
      owner: { login: owner },
    };
    repos.set(fullName, repo);
    return repo;
  }
  addRepo("alice", "demo-app", true);
  addRepo("bob", "worker", true);
  for (let i = 1; i <= 5; i += 1) {
    addRepo("alice", `extra-${i}`, true);
    addRepo("bob", `extra-${i}`, true);
  }

  function nextSha(prefix) {
    shaSeq += 1;
    return `${prefix}${String(shaSeq).padStart(8, "0")}`;
  }

  function authUser(req) {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    return tokenToUser.get(token) || null;
  }

  function ownedRepo(user, fullName) {
    const repo = repos.get(fullName);
    if (!repo) return null;
    if (repo.private && repo.owner.login !== user.login) return null;
    return repo;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const method = req.method || "GET";
      const body = ["POST", "PATCH", "PUT"].includes(method) ? await readBody(req) : null;

      if (pathname === "/login/oauth/access_token" && method === "POST") {
        const code = body && typeof body === "object" ? body.code : "";
        const account = codeToAccount.get(code);
        if (!account) return sendJson(res, 400, { error: "bad_verification_code" });
        return sendJson(res, 200, {
          access_token: account.token,
          token_type: "bearer",
          scope: "read:user repo",
        });
      }

      const user = authUser(req);
      if (!user) return sendJson(res, 401, { message: "Bad credentials" });

      if (pathname === "/user" && method === "GET") {
        return sendJson(res, 200, user);
      }

      if (pathname === "/user/repos" && method === "GET") {
        const list = [...repos.values()].filter((repo) => repo.owner.login === user.login || !repo.private);
        return sendJson(
          res,
          200,
          list.map((repo) => ({
            id: repo.id,
            full_name: repo.full_name,
            name: repo.name,
            private: repo.private,
            default_branch: repo.default_branch,
            html_url: repo.html_url,
            updated_at: repo.updated_at,
          })),
        );
      }

      if (pathname === "/user/repos" && method === "POST") {
        const input = body && typeof body === "object" ? body : {};
        const name = typeof input.name === "string" && input.name ? input.name : "repo";
        const fullName = `${user.login}/${name}`;
        if (repos.has(fullName)) return sendJson(res, 422, { message: "name already exists on this account" });
        const repo = addRepo(user.login, name, input.private !== false);
        return sendJson(res, 201, {
          id: repo.id,
          full_name: repo.full_name,
          name: repo.name,
          private: repo.private,
          default_branch: repo.default_branch,
          html_url: repo.html_url,
        });
      }

      let match = pathname.match(/^\/repos\/([^/]+)\/([^/]+)$/);
      if (match && method === "GET") {
        const repo = ownedRepo(user, `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`);
        if (!repo) return sendJson(res, 404, { message: "Not Found" });
        return sendJson(res, 200, {
          id: repo.id,
          full_name: repo.full_name,
          name: repo.name,
          private: repo.private,
          default_branch: repo.default_branch,
          html_url: repo.html_url,
          updated_at: repo.updated_at,
        });
      }

      match = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/ref\/heads\/(.+)$/);
      if (match && method === "GET") {
        const repo = ownedRepo(user, `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`);
        if (!repo) return sendJson(res, 404, { message: "Not Found" });
        return sendJson(res, 200, { object: { sha: "base-commit-00000001" } });
      }

      match = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/commits\/([^/]+)$/);
      if (match && method === "GET") {
        const repo = ownedRepo(user, `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`);
        if (!repo) return sendJson(res, 404, { message: "Not Found" });
        return sendJson(res, 200, { sha: "base-commit-00000001", tree: { sha: "base-tree-00000001" } });
      }

      match = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/(blobs|trees|commits)$/);
      if (match && method === "POST") {
        const repo = ownedRepo(user, `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`);
        if (!repo) return sendJson(res, 404, { message: "Not Found" });
        const kind = match[3];
        if (kind === "blobs") return sendJson(res, 201, { sha: nextSha("blob") });
        if (kind === "trees") return sendJson(res, 201, { sha: nextSha("tree") });
        return sendJson(res, 201, {
          sha: nextSha("commit"),
          tree: { sha: body && typeof body === "object" ? body.tree : "base-tree-00000001" },
        });
      }

      match = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/refs\/heads\/(.+)$/);
      if (match && method === "PATCH") {
        const repo = ownedRepo(user, `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`);
        if (!repo) return sendJson(res, 404, { message: "Not Found" });
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { message: "Not Found" });
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { message: error instanceof Error ? error.message : "mock github error" });
      } else {
        res.end();
      }
    }
  });

  return {
    server,
    repos,
    accounts,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      return { port, url: `http://127.0.0.1:${port}` };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function decodeCookie(cookieValue, secret) {
  const raw = Buffer.from(cookieValue, "base64url");
  const key = crypto.createHash("sha256").update(secret).digest();
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8"));
}

function decryptSecret(stored, aad, keyBase64) {
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("bad secret format");
  const key = Buffer.from(keyBase64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1], "base64url"));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  await db.query(
    "truncate table audit_events, domains, deployments, env_vars, projects, sessions, github_connections, users restart identity cascade",
  );

  const github = createMockGitHub();
  const githubInfo = await github.listen();
  const runtime = createMockRuntime({ token: RUNTIME_TOKEN });
  const runtimeInfo = await runtime.listen();

  const nextEnvBase = {
    ...process.env,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    DATABASE_URL: databaseUrl,
    AUTH_SECRET,
    SECRETS_KEY,
    GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET,
    GITHUB_OAUTH_BASE: githubInfo.url,
    GITHUB_API_BASE: githubInfo.url,
    HOSTED_RUNTIME_ENABLED: "true",
    RUNTIME_API_URL: runtimeInfo.url,
    RUNTIME_API_TOKEN: RUNTIME_TOKEN,
    VERCEL_TOKEN: "",
  };

  function spawnNext(port, extraEnv = {}) {
    let logs = "";
    const proc = spawn(
      process.execPath,
      [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port)],
      {
        cwd: root,
        env: { ...nextEnvBase, ...extraEnv },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    proc.stdout.on("data", (chunk) => {
      logs += chunk.toString();
    });
    proc.stderr.on("data", (chunk) => {
      logs += chunk.toString();
    });
    return { proc, getLogs: () => logs };
  }

  async function waitForServer(url, proc, getLogs) {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${url}/api/health`);
        if (response.ok) return;
      } catch {
        /* starting */
      }
      if (proc.exitCode !== null) break;
      await sleep(300);
    }
    throw new Error(`Next server failed to start (exit ${proc.exitCode}).\n${getLogs()}`);
  }

  async function stopNext(proc) {
    try {
      proc.kill("SIGTERM");
    } catch {
      /* already stopped */
    }
    await Promise.race([new Promise((resolve) => proc.once("exit", resolve)), sleep(5000)]);
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }
  }

  const nextPort = await freePort();
  const base = `http://127.0.0.1:${nextPort}`;
  const mainNext = spawnNext(nextPort);
  const nextProc = mainNext.proc;
  const serverLogs = mainNext.getLogs;

  async function call(method, route, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.cookie) headers.Cookie = options.cookie;
    let body;
    if (options.form !== undefined) {
      body = options.form;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const response = await fetch(`${options.base || base}${route}`, {
      method,
      headers,
      body,
      redirect: "manual",
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return {
      status: response.status,
      text,
      json,
      headers: response.headers,
      setCookies: response.headers.getSetCookie ? response.headers.getSetCookie() : [],
    };
  }

  async function startConnect() {
    const connect = await fetch(`${base}/api/github/connect`, { redirect: "manual" });
    const setCookies = connect.headers.getSetCookie ? connect.headers.getSetCookie() : [];
    const stateRaw = setCookies.find((value) => value.startsWith("aadi_host_oauth_state=")) || "";
    const stateCookie = stateRaw ? stateRaw.split(";")[0] : "";
    const location = connect.headers.get("location") || "";
    const state = location ? new URL(location).searchParams.get("state") : null;
    return { status: connect.status, location, state, stateCookie, stateRaw, setCookies };
  }

  async function signIn(code) {
    const connect = await startConnect();
    check(`connect redirects (${code})`, connect.status >= 300 && connect.status < 400, `status ${connect.status}`);
    check(`connect state signed (${code})`, Boolean(connect.state), connect.location);
    check(
      `connect state cookie is HttpOnly + SameSite=Lax + Secure + callback-scoped (${code})`,
      /HttpOnly/i.test(connect.stateRaw) &&
        /SameSite=Lax/i.test(connect.stateRaw) &&
        /Secure/i.test(connect.stateRaw) &&
        /Path=\/api\/github\/callback/i.test(connect.stateRaw),
      connect.stateRaw,
    );
    const callback = await fetch(
      `${base}/api/github/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(connect.state || "")}`,
      { redirect: "manual", headers: connect.stateCookie ? { Cookie: connect.stateCookie } : {} },
    );
    const setCookies = callback.headers.getSetCookie ? callback.headers.getSetCookie() : [];
    const cookie = setCookies.map((value) => value.split(";")[0]).find((value) => value.startsWith("aadi_host_session="));
    const clearedStateCookie = setCookies.find((value) => value.startsWith("aadi_host_oauth_state=")) || "";
    check(
      `callback clears the browser nonce cookie (${code})`,
      clearedStateCookie !== "" && /Max-Age=0/i.test(clearedStateCookie),
      clearedStateCookie,
    );
    return {
      status: callback.status,
      location: callback.headers.get("location") || "",
      cookie: cookie || "",
      cookieValue: cookie ? cookie.slice("aadi_host_session=".length) : "",
      setCookies,
    };
  }

  async function runtimeTest(method, route, body) {
    const response = await fetch(`${runtimeInfo.url.replace(/\/v1$/, "")}${route}`, {
      method,
      headers: {
        Authorization: `Bearer ${RUNTIME_TOKEN}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return response.json().catch(() => null);
  }

  try {
    await waitForServer(base, nextProc, serverLogs);

    // -----------------------------------------------------------------------
    section("Auth: OAuth state binding, two GitHub accounts, session cookie v2");
    const unauth = await call("GET", "/api/projects");
    check("unauthenticated API request is 401", unauth.status === 401, `status ${unauth.status}`);

    const loginPage = await call("GET", "/login");
    check(
      "baseline security headers are present",
      loginPage.status === 200 &&
        loginPage.headers.get("x-content-type-options") === "nosniff" &&
        loginPage.headers.get("x-frame-options") === "DENY",
      `${loginPage.status} ${loginPage.headers.get("x-content-type-options")} ${loginPage.headers.get("x-frame-options")}`,
    );

    const stateProbe = await startConnect();
    check(
      "connect state cookie is HttpOnly + SameSite=Lax + Secure + callback-scoped",
      /HttpOnly/i.test(stateProbe.stateRaw) &&
        /SameSite=Lax/i.test(stateProbe.stateRaw) &&
        /Secure/i.test(stateProbe.stateRaw) &&
        /Path=\/api\/github\/callback/i.test(stateProbe.stateRaw),
      stateProbe.stateRaw,
    );
    const noCookieCallback = await fetch(
      `${base}/api/github/callback?code=code-alice&state=${encodeURIComponent(stateProbe.state || "")}`,
      { redirect: "manual" },
    );
    check(
      "OAuth callback without the browser nonce cookie is rejected",
      noCookieCallback.status === 400 && !(noCookieCallback.headers.get("set-cookie") || "").includes("aadi_host_session="),
      `status ${noCookieCallback.status}`,
    );
    const wrongCookieCallback = await fetch(
      `${base}/api/github/callback?code=code-alice&state=${encodeURIComponent(stateProbe.state || "")}`,
      { redirect: "manual", headers: { Cookie: "aadi_host_oauth_state=wrong-nonce-value-1234567890" } },
    );
    check("OAuth callback with a mismatched nonce cookie is rejected", wrongCookieCallback.status === 400);
    const probeA = await startConnect();
    const probeB = await startConnect();
    const crossedCookieCallback = await fetch(
      `${base}/api/github/callback?code=code-alice&state=${encodeURIComponent(probeA.state || "")}`,
      { redirect: "manual", headers: { Cookie: probeB.stateCookie } },
    );
    check("OAuth state cannot be replayed with another browser's nonce", crossedCookieCallback.status === 400);
    const usersBeforeLogin = (await db.query("select count(*)::int as count from users")).rows[0].count;
    check("rejected OAuth callbacks create no user", usersBeforeLogin === 0);

    const aliceLogin = await signIn("code-alice");
    const bobLogin = await signIn("code-bob");
    check("alice callback succeeds", aliceLogin.status >= 300 && aliceLogin.status < 400, `status ${aliceLogin.status} ${aliceLogin.location}`);
    check("bob callback succeeds", bobLogin.status >= 300 && bobLogin.status < 400, `status ${bobLogin.status} ${bobLogin.location}`);
    check("alice session cookie set", Boolean(aliceLogin.cookie));
    check("bob session cookie set", Boolean(bobLogin.cookie));
    const rawCookie = aliceLogin.setCookies.find((value) => value.startsWith("aadi_host_session=")) || "";
    check(
      "session cookie is HttpOnly + SameSite=Lax + Secure",
      /HttpOnly/i.test(rawCookie) && /SameSite=Lax/i.test(rawCookie) && /Secure/i.test(rawCookie),
      rawCookie,
    );
    check("session cookie value contains no readable token", !aliceLogin.cookieValue.includes("gho_"));

    const alicePayload = aliceLogin.cookieValue ? decodeCookie(aliceLogin.cookieValue, AUTH_SECRET) : {};
    const bobPayload = bobLogin.cookieValue ? decodeCookie(bobLogin.cookieValue, AUTH_SECRET) : {};
    check("alice cookie v2 shape", alicePayload.v === 2 && typeof alicePayload.sid === "string" && typeof alicePayload.uid === "string" && alicePayload.login === "alice", JSON.stringify(Object.keys(alicePayload)));
    check(
      "session cookie carries no GitHub token",
      !JSON.stringify(alicePayload).includes("gho_") && !("access_token" in alicePayload) && !("token" in alicePayload),
      JSON.stringify(alicePayload),
    );
    check("bob cookie v2 shape", bobPayload.v === 2 && bobPayload.login === "bob" && typeof bobPayload.uid === "string");

    const evilOrigin = await call("POST", "/api/projects", {
      cookie: aliceLogin.cookie,
      headers: { Origin: "https://evil.example" },
      body: { repoFullName: "alice/demo-app" },
    });
    check(
      "cross-site Origin on mutating API is rejected",
      evilOrigin.status === 403 && typeof evilOrigin.json?.error === "string",
      `${evilOrigin.status} ${evilOrigin.text.slice(0, 160)}`,
    );
    const aliceMeBefore = await call("GET", "/api/projects", { cookie: aliceLogin.cookie });
    check(
      "cross-site rejected request did not create a project",
      aliceMeBefore.status === 200 && aliceMeBefore.json?.projects?.length === 0,
      aliceMeBefore.text.slice(0, 200),
    );

    const aliceMe = await call("GET", "/api/me", { cookie: aliceLogin.cookie });
    check("alice /api/me lists profile", aliceMe.status === 200 && aliceMe.json?.user?.login === "alice" && aliceMe.json?.github?.connected === true, aliceMe.text.slice(0, 200));
    const bobMe = await call("GET", "/api/me", { cookie: bobLogin.cookie });
    check("bob /api/me lists profile", bobMe.status === 200 && bobMe.json?.user?.login === "bob");
    check("two users have distinct ids", alicePayload.uid !== bobPayload.uid);

    const usersRows = (await db.query("select id, login from users order by login")).rows;
    check("database has both users", usersRows.length === 2 && usersRows[0].login === "alice" && usersRows[1].login === "bob", JSON.stringify(usersRows));
    const aliceUserId = usersRows.find((row) => row.login === "alice").id;
    const bobUserId = usersRows.find((row) => row.login === "bob").id;

    const sessionRow = (
      await db.query("select id_hash, revoked_at from sessions where user_id = $1 limit 1", [aliceUserId])
    ).rows[0];
    const sidHash = crypto.createHash("sha256").update(String(alicePayload.sid)).digest("hex");
    check("session stored as hash, not raw sid", sessionRow && sessionRow.id_hash === sidHash && sessionRow.id_hash !== alicePayload.sid);

    const connRows = (
      await db.query("select user_id, access_token_enc from github_connections order by user_id")
    ).rows;
    check("GitHub tokens stored encrypted", connRows.length === 2 && connRows.every((row) => row.access_token_enc.startsWith("v1.")));
    check(
      "GitHub token ciphertext has no plaintext token",
      !connRows.some((row) => row.access_token_enc.includes("gho_")),
    );
    const aliceConn = connRows.find((row) => row.user_id === aliceUserId);
    const decryptedToken = decryptSecret(aliceConn.access_token_enc, `github_token:${aliceUserId}`, SECRETS_KEY);
    check("GitHub token decrypts with owning AAD", decryptedToken === github.accounts["code-alice"].token);

    // -----------------------------------------------------------------------
    section("Projects: CRUD, ownership, blank-PATCH fix");
    const bobEmpty = await call("GET", "/api/projects", { cookie: bobLogin.cookie });
    check("fresh account starts with an empty workspace", bobEmpty.status === 200 && Array.isArray(bobEmpty.json?.projects) && bobEmpty.json.projects.length === 0, bobEmpty.text.slice(0, 200));

    const aliceCreate = await call("POST", "/api/projects", {
      cookie: aliceLogin.cookie,
      body: { repoFullName: "alice/demo-app" },
    });
    check("alice creates project", aliceCreate.status === 201 && typeof aliceCreate.json?.project?.id === "string", aliceCreate.text.slice(0, 300));
    const aliceProjectId = aliceCreate.json?.project?.id;

    const duplicate = await call("POST", "/api/projects", {
      cookie: aliceLogin.cookie,
      body: { repoFullName: "alice/demo-app" },
    });
    check("duplicate project is 409", duplicate.status === 409 && typeof duplicate.json?.error === "string");

    const bobCreate = await call("POST", "/api/projects", {
      cookie: bobLogin.cookie,
      body: { repoFullName: "bob/worker" },
    });
    check("bob creates project", bobCreate.status === 201 && typeof bobCreate.json?.project?.id === "string", bobCreate.text.slice(0, 300));
    const bobProjectId = bobCreate.json?.project?.id;

    const bobCrossRepo = await call("POST", "/api/projects", {
      cookie: bobLogin.cookie,
      body: { repoFullName: "alice/demo-app" },
    });
    check("bob cannot add alice's private repo", bobCrossRepo.status === 404, `${bobCrossRepo.status} ${bobCrossRepo.text.slice(0, 200)}`);

    const aliceList = await call("GET", "/api/projects", { cookie: aliceLogin.cookie });
    check("alice sees only her project", aliceList.status === 200 && aliceList.json.projects.length === 1 && aliceList.json.projects[0].id === aliceProjectId);
    const bobList = await call("GET", "/api/projects", { cookie: bobLogin.cookie });
    check("bob sees only his project", bobList.status === 200 && bobList.json.projects.length === 1 && bobList.json.projects[0].id === bobProjectId);

    // Cross-tenant project endpoints must all be 404 (no existence leak).
    const crossCalls = [
      ["GET", `/api/projects/${aliceProjectId}`],
      ["PATCH", `/api/projects/${aliceProjectId}`, { name: "hijacked" }],
      ["DELETE", `/api/projects/${aliceProjectId}`],
      ["GET", `/api/projects/${aliceProjectId}/env`],
      ["PUT", `/api/projects/${aliceProjectId}/env`, { environment: { HACK: "1" } }],
      ["POST", `/api/projects/${aliceProjectId}/deployments`, {}],
    ];
    for (const [method, route, body] of crossCalls) {
      const response = await call(method, route, { cookie: bobLogin.cookie, body });
      check(`bob ${method} ${route.replace(aliceProjectId, "{aliceProject}")} -> 404`, response.status === 404 && typeof response.json?.error === "string", `${response.status} ${response.text.slice(0, 160)}`);
    }
    const aliceStill = await call("GET", `/api/projects/${aliceProjectId}`, { cookie: aliceLogin.cookie });
    check("alice project untouched after bob attempts", aliceStill.status === 200 && aliceStill.json?.project?.name === "demo-app");

    const patch1 = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: { buildCommand: "npm run build", startCommand: "npm start", rootDirectory: "/app" },
    });
    check("alice saves build/start commands", patch1.status === 200 && patch1.json?.project?.buildCommand === "npm run build" && patch1.json?.project?.startCommand === "npm start");

    const patch2 = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: { rootDirectory: "/" },
    });
    check(
      "partial PATCH does not blank build/start commands",
      patch2.status === 200 &&
        patch2.json?.project?.buildCommand === "npm run build" &&
        patch2.json?.project?.startCommand === "npm start" &&
        patch2.json?.project?.rootDirectory === "/",
      patch2.text.slice(0, 300),
    );
    const patchEmpty = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: {},
    });
    check("empty PATCH is rejected with string error", patchEmpty.status === 400 && typeof patchEmpty.json?.error === "string");

    // -----------------------------------------------------------------------
    section("Environment variables: encrypted at rest, never echoed");
    const envSecret = "s3cret-env-value-xyz-123";
    const envSecret2 = "another-secret-abc-456";
    const putEnv = await call("PUT", `/api/projects/${aliceProjectId}/env`, {
      cookie: aliceLogin.cookie,
      body: { set: { DATABASE_PASSWORD: envSecret, API_KEY: envSecret2 } },
    });
    check("env PUT succeeds and returns keys only", putEnv.status === 200 && Array.isArray(putEnv.json?.keys) && putEnv.json.keys.includes("DATABASE_PASSWORD"), putEnv.text.slice(0, 200));
    check("env PUT response contains no values", !putEnv.text.includes(envSecret) && !putEnv.text.includes(envSecret2));

    const getEnv = await call("GET", `/api/projects/${aliceProjectId}/env`, { cookie: aliceLogin.cookie });
    check("env GET returns keys without values", getEnv.status === 200 && !getEnv.text.includes(envSecret) && !getEnv.text.includes(envSecret2), getEnv.text.slice(0, 200));
    const getProject = await call("GET", `/api/projects/${aliceProjectId}`, { cookie: aliceLogin.cookie });
    check("project GET returns envKeys without values", getProject.status === 200 && Array.isArray(getProject.json?.project?.envKeys) && !getProject.text.includes(envSecret));

    const envRows = (
      await db.query("select key, value_enc from env_vars where project_id = $1 order by key", [aliceProjectId])
    ).rows;
    check("env values stored encrypted", envRows.length === 2 && envRows.every((row) => row.value_enc.startsWith("v1.")));
    check("env ciphertext has no plaintext", !envRows.some((row) => row.value_enc.includes(envSecret) || row.value_enc.includes(envSecret2)));
    const dbPasswordRow = envRows.find((row) => row.key === "DATABASE_PASSWORD");
    check(
      "env value decrypts with project AAD",
      decryptSecret(dbPasswordRow.value_enc, `env:${aliceProjectId}`, SECRETS_KEY) === envSecret,
    );

    const badEnv = await call("PUT", `/api/projects/${aliceProjectId}/env`, {
      cookie: aliceLogin.cookie,
      body: { environment: { "1BAD": "x" } },
    });
    check("invalid env key rejected", badEnv.status === 400 && typeof badEnv.json?.error === "string");

    // -----------------------------------------------------------------------
    section("Deployment orchestration + tenant-aware runtime proxy");
    const startIndex = runtime.state.requests.length;
    const firstDeploy = await call("POST", `/api/projects/${aliceProjectId}/deployments`, {
      cookie: aliceLogin.cookie,
      headers: { "Idempotency-Key": "idem-alice-deploy-0001" },
      body: {},
    });
    check("deployment queued 202", firstDeploy.status === 202 && typeof firstDeploy.json?.deployment?.id === "string", firstDeploy.text.slice(0, 300));
    const firstDeploymentId = firstDeploy.json?.deployment?.id;
    check("deployment response contains no secrets", !firstDeploy.text.includes(envSecret) && !firstDeploy.text.includes("gho_"));

    const deployRequests = runtime.state.requests.slice(startIndex);
    const createAppReq = deployRequests.find((entry) => entry.method === "POST" && entry.path === "/apps");
    const createDepReq = deployRequests.find((entry) => entry.method === "POST" && /^\/apps\/[^/]+\/deployments$/.test(entry.path));
    check("runtime got POST /apps", Boolean(createAppReq));
    check("runtime got POST /apps/{id}/deployments", Boolean(createDepReq));
    if (createAppReq) {
      check("POST /apps carries tenant header", createAppReq.headers["x-aadi-tenant-id"] === aliceUserId, createAppReq.headers["x-aadi-tenant-id"]);
      check("POST /apps carries service bearer", createAppReq.headers.authorization === `Bearer ${RUNTIME_TOKEN}`);
      check("POST /apps carries request source", createAppReq.headers["x-request-source"] === "aadi-x-host");
      check("POST /apps carries unique request id", typeof createAppReq.headers["x-request-id"] === "string" && createAppReq.headers["x-request-id"].length > 8);
      check("POST /apps forwards Idempotency-Key", createAppReq.idempotencyKey === "idem-alice-deploy-0001");
      check("POST /apps forwards GitHub token", createAppReq.githubToken === github.accounts["code-alice"].token);
      check("POST /apps receives decrypted env", createAppReq.body?.environment?.DATABASE_PASSWORD === envSecret, JSON.stringify(createAppReq.body?.environment));
      check("POST /apps receives plan resources", createAppReq.body?.resources?.cpu === 0.5 && createAppReq.body?.resources?.memoryMb === 512 && createAppReq.body?.resources?.diskMb === 1024, JSON.stringify(createAppReq.body?.resources));
      check("POST /apps receives repo source", createAppReq.body?.source?.repository === "alice/demo-app");
    }
    if (createDepReq) {
      check("deploy call carries tenant header", createDepReq.headers["x-aadi-tenant-id"] === aliceUserId);
      check("deploy call forwards Idempotency-Key", createDepReq.idempotencyKey === "idem-alice-deploy-0001");
      check("deploy call forwards GitHub token", createDepReq.githubToken === github.accounts["code-alice"].token);
    }

    const depRows = (
      await db.query("select runtime_deployment_id, project_id, status from deployments where project_id = $1", [aliceProjectId])
    ).rows;
    check("deployment row persisted", depRows.length === 1 && depRows[0].runtime_deployment_id === firstDeploymentId, JSON.stringify(depRows));

    const aliceProjectAfterDeploy = await call("GET", `/api/projects/${aliceProjectId}`, { cookie: aliceLogin.cookie });
    const aliceAppId = aliceProjectAfterDeploy.json?.project?.runtimeAppId;
    check("project stores runtime app id", typeof aliceAppId === "string" && aliceAppId.startsWith("app_"));

    // Cross-tenant runtime access is blocked before the runtime is called.
    const beforeCross = runtime.state.requests.length;
    const bobRuntimeCross = [
      ["GET", `/api/runtime/apps/${aliceAppId}`],
      ["GET", `/api/runtime/apps/${aliceAppId}/logs`],
      ["GET", `/api/runtime/apps/${aliceAppId}/deployments`],
      ["POST", `/api/runtime/apps/${aliceAppId}/restart`, {}],
      ["GET", `/api/runtime/apps/${aliceAppId}/env`],
      ["POST", `/api/runtime/apps/${aliceAppId}/deployments`, {}],
      ["PATCH", `/api/runtime/apps/${aliceAppId}`, { rootDirectory: "/hijack" }],
      ["GET", `/api/runtime/deployments/${firstDeploymentId}`],
      ["GET", `/api/runtime/deployments/${firstDeploymentId}/logs`],
      ["GET", `/api/runtime/apps/nonexistent-app`],
    ];
    for (const [method, route, body] of bobRuntimeCross) {
      const response = await call(method, route, { cookie: bobLogin.cookie, body });
      check(
        `bob ${method} ${route.replace(aliceAppId || "none", "{app}").replace(firstDeploymentId || "none", "{dep}")} -> 404`,
        response.status === 404 && typeof response.json?.error === "string",
        `${response.status} ${response.text.slice(0, 160)}`,
      );
    }
    check("cross-tenant calls never reach the runtime", runtime.state.requests.length === beforeCross, `added ${runtime.state.requests.length - beforeCross}`);

    const bobRuntimeList = await call("GET", "/api/runtime/apps", { cookie: bobLogin.cookie });
    check("bob runtime app list is empty", bobRuntimeList.status === 200 && Array.isArray(bobRuntimeList.json?.apps) && bobRuntimeList.json.apps.length === 0, bobRuntimeList.text.slice(0, 200));

    const aliceRuntimeList = await call("GET", "/api/runtime/apps", { cookie: aliceLogin.cookie });
    check("alice runtime app list has her app", aliceRuntimeList.status === 200 && aliceRuntimeList.json?.apps?.some((app) => app.id === aliceAppId), aliceRuntimeList.text.slice(0, 200));

    const aliceLogs = await call("GET", `/api/runtime/apps/${aliceAppId}/logs`, { cookie: aliceLogin.cookie });
    check("alice reads app logs", aliceLogs.status === 200 && Array.isArray(aliceLogs.json?.logs), aliceLogs.text.slice(0, 200));

    const aliceDeployment = await call("GET", `/api/runtime/deployments/${firstDeploymentId}`, { cookie: aliceLogin.cookie });
    check("alice reads own deployment", aliceDeployment.status === 200 && aliceDeployment.json?.deployment?.id === firstDeploymentId, aliceDeployment.text.slice(0, 200));

    const aliceDeploymentLogs = await call("GET", `/api/runtime/deployments/${firstDeploymentId}/logs`, { cookie: aliceLogin.cookie });
    check("alice reads own deployment logs", aliceDeploymentLogs.status === 200 && Array.isArray(aliceDeploymentLogs.json?.logs));

    // Runtime PATCH must not be able to change resources / plan limits.
    const patchCountBeforeBlock = runtime.state.requests.length;
    const blockedResourcePatch = await call("PATCH", `/api/runtime/apps/${aliceAppId}`, {
      cookie: aliceLogin.cookie,
      body: { resources: { cpu: 8, memoryMb: 8192, diskMb: 100000 }, rootDirectory: "/hijack" },
    });
    check(
      "runtime PATCH with resources object is rejected",
      blockedResourcePatch.status === 400 && typeof blockedResourcePatch.json?.error === "string",
      `${blockedResourcePatch.status} ${blockedResourcePatch.text.slice(0, 160)}`,
    );
    const blockedLimitPatch = await call("PATCH", `/api/runtime/apps/${aliceAppId}`, {
      cookie: aliceLogin.cookie,
      body: { memoryLimitMb: 4096 },
    });
    check(
      "runtime PATCH with resource limit field is rejected",
      blockedLimitPatch.status === 400 && typeof blockedLimitPatch.json?.error === "string",
      `${blockedLimitPatch.status} ${blockedLimitPatch.text.slice(0, 160)}`,
    );
    check(
      "rejected runtime PATCH requests never reach the runtime",
      runtime.state.requests.length === patchCountBeforeBlock,
      `added ${runtime.state.requests.length - patchCountBeforeBlock}`,
    );
    const resourcesBefore = runtime.state.apps.get(aliceAppId)?.resources;
    const allowedPatchStart = runtime.state.requests.length;
    const allowedPatch = await call("PATCH", `/api/runtime/apps/${aliceAppId}`, {
      cookie: aliceLogin.cookie,
      body: { rootDirectory: "/app-settings", unknownField: "ignored" },
    });
    check("runtime PATCH with allowed settings succeeds", allowedPatch.status === 200, allowedPatch.text.slice(0, 160));
    const proxyPatchReq = runtime.state.requests
      .slice(allowedPatchStart)
      .find((entry) => entry.method === "PATCH" && entry.path === `/apps/${aliceAppId}`);
    check(
      "runtime PATCH forwards only allowed settings fields",
      proxyPatchReq && JSON.stringify(proxyPatchReq.body) === JSON.stringify({ rootDirectory: "/app-settings" }),
      JSON.stringify(proxyPatchReq?.body),
    );
    check(
      "runtime PATCH did not change app resources",
      JSON.stringify(runtime.state.apps.get(aliceAppId)?.resources) === JSON.stringify(resourcesBefore),
      JSON.stringify(runtime.state.apps.get(aliceAppId)?.resources),
    );

    // Redeploy: settings PATCH + env PUT (no GitHub token) + deploy (token).
    const redeployIndex = runtime.state.requests.length;
    const secondDeploy = await call("POST", `/api/projects/${aliceProjectId}/deployments`, {
      cookie: aliceLogin.cookie,
      headers: { "Idempotency-Key": "idem-alice-deploy-0002" },
      body: {},
    });
    check("redeploy queued 202", secondDeploy.status === 202 && secondDeploy.json?.deployment?.id !== firstDeploymentId);
    const redeployRequests = runtime.state.requests.slice(redeployIndex);
    const patchReq = redeployRequests.find((entry) => entry.method === "PATCH" && entry.path === `/apps/${aliceAppId}`);
    const envReq = redeployRequests.find((entry) => entry.method === "PUT" && entry.path === `/apps/${aliceAppId}/env`);
    const depReq2 = redeployRequests.find((entry) => entry.method === "POST" && entry.path === `/apps/${aliceAppId}/deployments`);
    check("redeploy patches settings", Boolean(patchReq));
    check("redeploy pushes env separately", Boolean(envReq));
    check("redeploy queues deployment", Boolean(depReq2));
    check("settings PATCH carries no GitHub token", patchReq && !patchReq.githubToken);
    check("env PUT carries no GitHub token", envReq && !envReq.githubToken);
    check("settings PATCH body has no environment", patchReq && !("environment" in (patchReq.body || {})));
    check("deployment call carries GitHub token on redeploy", depReq2 && depReq2.githubToken === github.accounts["code-alice"].token);
    check(
      "all runtime calls carry tenant header",
      runtime.state.requests.every((entry) => typeof entry.headers["x-aadi-tenant-id"] === "string" && entry.headers["x-aadi-tenant-id"].length > 0),
    );

    // Idempotency replay through the proxy.
    const replay1 = await call("POST", `/api/runtime/apps/${aliceAppId}/deployments`, {
      cookie: aliceLogin.cookie,
      headers: { "Idempotency-Key": "idem-replay-0001" },
      body: {},
    });
    const replay2 = await call("POST", `/api/runtime/apps/${aliceAppId}/deployments`, {
      cookie: aliceLogin.cookie,
      headers: { "Idempotency-Key": "idem-replay-0001" },
      body: {},
    });
    check(
      "duplicate Idempotency-Key returns same deployment",
      replay1.status === 202 && replay2.status === 202 && replay1.json?.deployment?.id && replay1.json.deployment.id === replay2.json.deployment.id,
      `${replay1.status}/${replay2.status} ${replay1.text.slice(0, 120)} ${replay2.text.slice(0, 120)}`,
    );

    // Defense in depth: dashboard filters out non-owned apps in list responses.
    await runtimeTest("POST", "/__test/config", {
      leakForeignApps: true,
      seedForeignApp: { id: "app_foreign_9999", tenantId: "other-tenant", name: "foreign-app" },
    });
    const leakedList = await call("GET", "/api/runtime/apps", { cookie: aliceLogin.cookie });
    check(
      "dashboard drops foreign apps from runtime list",
      leakedList.status === 200 && !leakedList.json.apps.some((app) => app.id === "app_foreign_9999"),
      leakedList.text.slice(0, 300),
    );
    await runtimeTest("POST", "/__test/config", { leakForeignApps: false });

    // Proxy scrubbing of environment values returned by a misbehaving runtime.
    await runtimeTest("POST", "/__test/config", { leakEnvironment: true });
    const leakedApp = await call("GET", `/api/runtime/apps/${aliceAppId}`, { cookie: aliceLogin.cookie });
    check(
      "dashboard strips environment from runtime app payload",
      leakedApp.status === 200 &&
        !("environment" in (leakedApp.json?.app || leakedApp.json || {})) &&
        !leakedApp.text.includes(envSecret),
      leakedApp.text.slice(0, 300),
    );
    await runtimeTest("POST", "/__test/config", { leakEnvironment: false });

    // Scalar secret fields (not just environment objects) must be dropped.
    await runtimeTest("POST", "/__test/config", { leakScalarToken: true });
    const scalarLeak = await call("GET", `/api/runtime/apps/${aliceAppId}`, { cookie: aliceLogin.cookie });
    const scalarPayload = scalarLeak.json?.app || scalarLeak.json || {};
    check(
      "dashboard strips scalar token fields from runtime payload",
      scalarLeak.status === 200 &&
        !scalarLeak.text.includes("gho_scalar_leak") &&
        !scalarLeak.text.includes("sk_live_scalar_secret") &&
        !("access_token" in scalarPayload) &&
        !("token" in scalarPayload),
      scalarLeak.text.slice(0, 300),
    );
    await runtimeTest("POST", "/__test/config", { leakScalarToken: false });

    // Runtime error normalisation (D2): nested object -> top-level string.
    await runtimeTest("POST", "/__test/error", {
      method: "GET",
      pathRegex: "^apps/[^/]+/logs$",
      status: 500,
      body: { error: { code: "BOOM", message: "Runtime blew up." } },
    });
    const normalized = await call("GET", `/api/runtime/apps/${aliceAppId}/logs`, { cookie: aliceLogin.cookie });
    check(
      "nested runtime error becomes top-level string",
      normalized.status === 500 && normalized.json?.error === "Runtime blew up." && typeof normalized.json.error === "string",
      `${normalized.status} ${normalized.text.slice(0, 200)}`,
    );
    await runtimeTest("POST", "/__test/error", {
      method: "GET",
      pathRegex: "^apps/[^/]+/logs$",
      status: 422,
      body: { error: { code: "NO_MESSAGE" } },
    });
    const fallbackError = await call("GET", `/api/runtime/apps/${aliceAppId}/logs`, { cookie: aliceLogin.cookie });
    check(
      "unusable runtime error falls back to a string",
      fallbackError.status === 422 && typeof fallbackError.json?.error === "string" && fallbackError.json.error.length > 0,
      `${fallbackError.status} ${fallbackError.text.slice(0, 200)}`,
    );
    await runtimeTest("POST", "/__test/error", {});

    // Health gating: 200 with ok:false must become 503.
    const healthOk = await call("GET", "/api/runtime/health", { cookie: aliceLogin.cookie });
    check("runtime health ok", healthOk.status === 200 && healthOk.json?.ok === true, healthOk.text.slice(0, 200));
    await runtimeTest("POST", "/__test/config", { healthOk: false });
    const healthBad = await call("GET", "/api/runtime/health", { cookie: aliceLogin.cookie });
    check("runtime health ok:false becomes 503", healthBad.status === 503 && typeof healthBad.json?.error === "string", `${healthBad.status} ${healthBad.text.slice(0, 200)}`);
    await runtimeTest("POST", "/__test/config", { healthOk: true });

    // Env write through the proxy stays in sync with the database.
    const runtimeEnvSecret = "rt-secret-value-999";
    const proxyEnvPut = await call("PUT", `/api/runtime/apps/${aliceAppId}/env`, {
      cookie: aliceLogin.cookie,
      body: { environment: { RUNTIME_ONLY: runtimeEnvSecret } },
    });
    check("runtime env PUT via proxy succeeds", proxyEnvPut.status === 200 && !proxyEnvPut.text.includes(runtimeEnvSecret), `${proxyEnvPut.status} ${proxyEnvPut.text.slice(0, 200)}`);
    const runtimeOnlyRow = (
      await db.query("select value_enc from env_vars where project_id = $1 and key = 'RUNTIME_ONLY'", [aliceProjectId])
    ).rows[0];
    check(
      "runtime env PUT persisted encrypted",
      runtimeOnlyRow && runtimeOnlyRow.value_enc.startsWith("v1.") && !runtimeOnlyRow.value_enc.includes(runtimeEnvSecret),
    );
    const runtimeEnvGet = await call("GET", `/api/runtime/apps/${aliceAppId}/env`, { cookie: aliceLogin.cookie });
    check("runtime env GET returns no values", runtimeEnvGet.status === 200 && !runtimeEnvGet.text.includes(runtimeEnvSecret), runtimeEnvGet.text.slice(0, 200));

    // Deployment ownership: runtime payloads cannot claim or backfill another
    // project's deployment id, and malformed ids are ignored.
    const foreignDepId = "dep_owned_by_bob_0001";
    await db.query(
      "insert into deployments (project_id, runtime_deployment_id, status, url) values ($1, $2, $3, $4)",
      [bobProjectId, foreignDepId, "queued", null],
    );
    runtime.state.deployments.set(foreignDepId, {
      id: foreignDepId,
      appId: aliceAppId,
      tenantId: aliceUserId,
      status: "running",
      createdAt: new Date().toISOString(),
      url: "https://hijack.invalid",
      logs: ["foreign deployment"],
    });
    runtime.state.deployments.set("bad id!", {
      id: "bad id!",
      appId: aliceAppId,
      tenantId: aliceUserId,
      status: "running",
      createdAt: new Date().toISOString(),
      url: null,
      logs: [],
    });
    const appDeps = await call("GET", `/api/runtime/apps/${aliceAppId}/deployments`, { cookie: aliceLogin.cookie });
    check(
      "deployment list drops ids owned by another project",
      appDeps.status === 200 &&
        Array.isArray(appDeps.json?.deployments) &&
        !appDeps.json.deployments.some((entry) => entry.id === foreignDepId) &&
        appDeps.json.deployments.some((entry) => entry.id === firstDeploymentId),
      appDeps.text.slice(0, 300),
    );
    check(
      "deployment list drops malformed deployment ids",
      Array.isArray(appDeps.json?.deployments) && !appDeps.json.deployments.some((entry) => entry.id === "bad id!"),
    );
    const foreignRowAfter = (
      await db.query("select project_id, status, url from deployments where runtime_deployment_id = $1", [foreignDepId])
    ).rows[0];
    check(
      "foreign deployment row is not modified by backfill",
      Boolean(foreignRowAfter) &&
        foreignRowAfter.project_id === bobProjectId &&
        foreignRowAfter.status === "queued" &&
        foreignRowAfter.url === null,
      JSON.stringify(foreignRowAfter),
    );
    const malformedRow = await db.query("select 1 from deployments where runtime_deployment_id = $1", ["bad id!"]);
    check("malformed deployment id is not inserted", malformedRow.rowCount === 0);

    // Queueing a deployment whose id is already tied to another project fails
    // and leaves the original row intact (project deployment endpoint).
    const collisionSeq = runtime.state.seq + 1;
    const collisionId = `dep_${String(collisionSeq).padStart(4, "0")}`;
    await db.query(
      "insert into deployments (project_id, runtime_deployment_id, status) values ($1, $2, $3)",
      [bobProjectId, collisionId, "queued"],
    );
    const collisionDeploy = await call("POST", `/api/projects/${aliceProjectId}/deployments`, {
      cookie: aliceLogin.cookie,
      headers: { "Idempotency-Key": "idem-alice-collision-0001" },
      body: {},
    });
    check(
      "deployment id collision with another project is rejected",
      collisionDeploy.status === 502 && typeof collisionDeploy.json?.error === "string",
      `${collisionDeploy.status} ${collisionDeploy.text.slice(0, 200)}`,
    );
    const collisionRow = (
      await db.query("select project_id from deployments where runtime_deployment_id = $1", [collisionId])
    ).rows[0];
    check("colliding deployment row stays with original project", collisionRow?.project_id === bobProjectId);

    // Same check through the runtime proxy deployment endpoint.
    const proxyCollisionSeq = runtime.state.seq + 1;
    const proxyCollisionId = `dep_${String(proxyCollisionSeq).padStart(4, "0")}`;
    await db.query(
      "insert into deployments (project_id, runtime_deployment_id, status) values ($1, $2, $3)",
      [bobProjectId, proxyCollisionId, "queued"],
    );
    const proxyCollisionDeploy = await call("POST", `/api/runtime/apps/${aliceAppId}/deployments`, {
      cookie: aliceLogin.cookie,
      headers: { "Idempotency-Key": "idem-alice-collision-0002" },
      body: {},
    });
    check(
      "runtime proxy deployment id collision is rejected",
      proxyCollisionDeploy.status === 502 && typeof proxyCollisionDeploy.json?.error === "string",
      `${proxyCollisionDeploy.status} ${proxyCollisionDeploy.text.slice(0, 200)}`,
    );
    const proxyCollisionRow = (
      await db.query("select project_id from deployments where runtime_deployment_id = $1", [proxyCollisionId])
    ).rows[0];
    check("proxy collision row stays with original project", proxyCollisionRow?.project_id === bobProjectId);

    // -----------------------------------------------------------------------
    section("ZIP import uses the signed-in user's token");
    const zipBytes = zipSync({ "index.js": strToU8("console.log('hello from zip');") });
    const aliceForm = new FormData();
    aliceForm.set("file", new Blob([zipBytes], { type: "application/zip" }), "demo.zip");
    const aliceZip = await call("POST", "/api/github/import-zip", {
      cookie: aliceLogin.cookie,
      form: aliceForm,
    });
    check(
      "alice ZIP import creates repo under alice",
      aliceZip.status === 200 && aliceZip.json?.repository?.fullName === "alice/demo" && aliceZip.json?.uploaded === 1,
      `${aliceZip.status} ${aliceZip.text.slice(0, 300)}`,
    );
    const bobForm = new FormData();
    bobForm.set("file", new Blob([zipBytes], { type: "application/zip" }), "bob-zip.zip");
    const bobZip = await call("POST", "/api/github/import-zip", {
      cookie: bobLogin.cookie,
      form: bobForm,
    });
    check(
      "bob ZIP import creates repo under bob",
      bobZip.status === 200 && bobZip.json?.repository?.fullName === "bob/bob-zip",
      `${bobZip.status} ${bobZip.text.slice(0, 300)}`,
    );
    const zipProject = await call("POST", "/api/projects", {
      cookie: aliceLogin.cookie,
      body: { repoFullName: "alice/demo", sourceType: "zip" },
    });
    check(
      "ZIP-imported repo can be added as a project",
      zipProject.status === 201 && zipProject.json?.project?.sourceType === "zip",
      `${zipProject.status} ${zipProject.text.slice(0, 200)}`,
    );

    // -----------------------------------------------------------------------
    section("Plan quotas: project creation, ZIP import, resource limits (two tenants)");
    const aliceBeforeQuota = await call("GET", "/api/projects", { cookie: aliceLogin.cookie });
    check(
      "alice has two projects before quota checks",
      aliceBeforeQuota.status === 200 && aliceBeforeQuota.json?.projects?.length === 2,
      aliceBeforeQuota.text.slice(0, 200),
    );

    const tooMuchCpu = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: { cpuLimit: 1 },
    });
    check(
      "CPU limit above plan is rejected (429)",
      tooMuchCpu.status === 429 && typeof tooMuchCpu.json?.error === "string",
      `${tooMuchCpu.status} ${tooMuchCpu.text.slice(0, 160)}`,
    );
    const tooMuchMemory = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: { memoryLimitMb: 2048 },
    });
    check(
      "memory limit above plan is rejected (429)",
      tooMuchMemory.status === 429 && typeof tooMuchMemory.json?.error === "string",
      `${tooMuchMemory.status} ${tooMuchMemory.text.slice(0, 160)}`,
    );
    const tooMuchDisk = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: { diskLimitMb: 4096 },
    });
    check(
      "disk limit above plan is rejected (429)",
      tooMuchDisk.status === 429 && typeof tooMuchDisk.json?.error === "string",
      `${tooMuchDisk.status} ${tooMuchDisk.text.slice(0, 160)}`,
    );
    const afterRejectedResources = await call("GET", `/api/projects/${aliceProjectId}`, { cookie: aliceLogin.cookie });
    check(
      "rejected resource updates leave limits unchanged",
      afterRejectedResources.status === 200 &&
        afterRejectedResources.json?.project?.cpuLimit === null &&
        afterRejectedResources.json?.project?.memoryLimitMb === null &&
        afterRejectedResources.json?.project?.diskLimitMb === null,
      afterRejectedResources.text.slice(0, 240),
    );
    const allowedResources = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: aliceLogin.cookie,
      body: { cpuLimit: 0.5, memoryLimitMb: 512, diskLimitMb: 1024 },
    });
    check(
      "resources within plan are accepted",
      allowedResources.status === 200 &&
        allowedResources.json?.project?.cpuLimit === 0.5 &&
        allowedResources.json?.project?.memoryLimitMb === 512 &&
        allowedResources.json?.project?.diskLimitMb === 1024,
      `${allowedResources.status} ${allowedResources.text.slice(0, 220)}`,
    );
    const bobCrossResource = await call("PATCH", `/api/projects/${aliceProjectId}`, {
      cookie: bobLogin.cookie,
      body: { cpuLimit: 0.1 },
    });
    check(
      "bob cannot change alice's resource limits (404)",
      bobCrossResource.status === 404 && typeof bobCrossResource.json?.error === "string",
      `${bobCrossResource.status}`,
    );

    for (let i = 1; i <= 3; i += 1) {
      const extra = await call("POST", "/api/projects", {
        cookie: aliceLogin.cookie,
        body: { repoFullName: `alice/extra-${i}` },
      });
      check(`alice creates project within quota ${i}`, extra.status === 201, `${extra.status} ${extra.text.slice(0, 160)}`);
    }
    const overQuota = await call("POST", "/api/projects", {
      cookie: aliceLogin.cookie,
      body: { repoFullName: "alice/extra-4" },
    });
    check(
      "project creation over plan quota is rejected (429)",
      overQuota.status === 429 && typeof overQuota.json?.error === "string",
      `${overQuota.status} ${overQuota.text.slice(0, 160)}`,
    );
    const aliceAfterQuota = await call("GET", "/api/projects", { cookie: aliceLogin.cookie });
    check(
      "alice remains at the plan max project count",
      aliceAfterQuota.status === 200 && aliceAfterQuota.json?.projects?.length === 5,
      aliceAfterQuota.text.slice(0, 200),
    );
    const bobStillCreates = await call("POST", "/api/projects", {
      cookie: bobLogin.cookie,
      body: { repoFullName: "bob/extra-1" },
    });
    check(
      "quota is per tenant: bob can still create a project",
      bobStillCreates.status === 201,
      `${bobStillCreates.status} ${bobStillCreates.text.slice(0, 160)}`,
    );

    const blockedForm = new FormData();
    blockedForm.set("file", new Blob([zipBytes], { type: "application/zip" }), "blocked-zip.zip");
    const blockedZip = await call("POST", "/api/github/import-zip", {
      cookie: aliceLogin.cookie,
      form: blockedForm,
    });
    check(
      "ZIP import over plan quota is rejected (429)",
      blockedZip.status === 429 && typeof blockedZip.json?.error === "string",
      `${blockedZip.status} ${blockedZip.text.slice(0, 160)}`,
    );
    check("blocked ZIP import created no repository", !github.repos.has("alice/blocked-zip"));

    const blockedImport = await call("POST", "/api/projects/import", {
      cookie: aliceLogin.cookie,
      body: { projects: [{ fullName: "alice/extra-4" }] },
    });
    check(
      "legacy project import at plan quota is rejected (429)",
      blockedImport.status === 429 && typeof blockedImport.json?.error === "string",
      `${blockedImport.status} ${blockedImport.text.slice(0, 160)}`,
    );
    const bobImport = await call("POST", "/api/projects/import", {
      cookie: bobLogin.cookie,
      body: { projects: [{ fullName: "bob/extra-2" }] },
    });
    check(
      "legacy project import works within another tenant's quota",
      bobImport.status === 200 && bobImport.json?.imported === 1,
      `${bobImport.status} ${bobImport.text.slice(0, 200)}`,
    );

    // -----------------------------------------------------------------------
    section("Legacy Vercel route: disabled by default, ownership-scoped when enabled");
    const vercelUnauth = await call("POST", "/api/deploy/vercel", { body: { repository: "alice/demo-app" } });
    check("unauthenticated Vercel route is 401", vercelUnauth.status === 401, `${vercelUnauth.status}`);
    const vercelDisabled = await call("POST", "/api/deploy/vercel", {
      cookie: aliceLogin.cookie,
      body: { repository: "alice/demo-app" },
    });
    check(
      "legacy Vercel route is disabled by default (410)",
      vercelDisabled.status === 410 && typeof vercelDisabled.json?.error === "string",
      `${vercelDisabled.status} ${vercelDisabled.text.slice(0, 200)}`,
    );
    const vercelDisabledGet = await call("GET", "/api/deploy/vercel?project=demo-app", {
      cookie: aliceLogin.cookie,
    });
    check(
      "legacy Vercel GET is disabled by default (410)",
      vercelDisabledGet.status === 410 && typeof vercelDisabledGet.json?.error === "string",
      `${vercelDisabledGet.status}`,
    );

    const legacyPort = await freePort();
    const legacyBase = `http://127.0.0.1:${legacyPort}`;
    const legacyNext = spawnNext(legacyPort, { LEGACY_VERCEL_DEPLOY_ENABLED: "true" });
    await waitForServer(legacyBase, legacyNext.proc, legacyNext.getLogs);
    try {
      const legacyBobPost = await call("POST", "/api/deploy/vercel", {
        base: legacyBase,
        cookie: bobLogin.cookie,
        body: { repository: "alice/demo-app" },
      });
      check(
        "enabled legacy route rejects another tenant's repo (404)",
        legacyBobPost.status === 404 && typeof legacyBobPost.json?.error === "string",
        `${legacyBobPost.status} ${legacyBobPost.text.slice(0, 160)}`,
      );
      const legacyBobGet = await call("GET", "/api/deploy/vercel?project=demo-app", {
        base: legacyBase,
        cookie: bobLogin.cookie,
      });
      check(
        "enabled legacy GET cannot read another tenant's project (404)",
        legacyBobGet.status === 404 && typeof legacyBobGet.json?.error === "string",
        `${legacyBobGet.status}`,
      );
      const legacyOwnerPost = await call("POST", "/api/deploy/vercel", {
        base: legacyBase,
        cookie: aliceLogin.cookie,
        body: { repository: "alice/demo-app" },
      });
      check(
        "enabled legacy route requires provider config for an owned repo (503)",
        legacyOwnerPost.status === 503 && typeof legacyOwnerPost.json?.error === "string",
        `${legacyOwnerPost.status} ${legacyOwnerPost.text.slice(0, 160)}`,
      );
      const legacyOwnerGet = await call("GET", "/api/deploy/vercel?project=demo-app", {
        base: legacyBase,
        cookie: aliceLogin.cookie,
      });
      check(
        "enabled legacy GET requires provider config for an owned project (503)",
        legacyOwnerGet.status === 503 && typeof legacyOwnerGet.json?.error === "string",
        `${legacyOwnerGet.status}`,
      );
      const legacyBadRepo = await call("POST", "/api/deploy/vercel", {
        base: legacyBase,
        cookie: aliceLogin.cookie,
        body: { repository: "not a repo" },
      });
      check(
        "enabled legacy route validates repository shape",
        legacyBadRepo.status === 400 && typeof legacyBadRepo.json?.error === "string",
      );
    } finally {
      await stopNext(legacyNext.proc);
    }

    // -----------------------------------------------------------------------
    section("Logout revokes only that session");
    const logout = await call("POST", "/api/auth/logout", { cookie: bobLogin.cookie });
    check("bob logout succeeds", logout.status === 200 && logout.json?.ok === true, `${logout.status} ${logout.text.slice(0, 120)}`);
    const bobAfterLogout = await call("GET", "/api/me", { cookie: bobLogin.cookie });
    check("revoked session is rejected", bobAfterLogout.status === 401, `${bobAfterLogout.status}`);
    const bobSession = (
      await db.query("select revoked_at from sessions where user_id = $1", [bobUserId])
    ).rows[0];
    check("session row marked revoked", bobSession && bobSession.revoked_at !== null);
    const aliceStillAuthed = await call("GET", "/api/me", { cookie: aliceLogin.cookie });
    check("alice session is unaffected by bob logout", aliceStillAuthed.status === 200);

    // Audit events recorded, no secrets in metadata.
    const auditRows = (await db.query("select action, meta from audit_events order by id")).rows;
    check("audit events recorded", auditRows.length >= 3, `rows=${auditRows.length}`);
    check(
      "audit metadata contains no secrets",
      !auditRows.some((row) => JSON.stringify(row.meta || {}).includes(envSecret)),
    );
  } finally {
    await stopNext(nextProc);
    await Promise.allSettled([github.close(), runtime.close()]);
    await db.end().catch(() => {});
  }

  const failed = results.filter((entry) => !entry.ok);
  const passed = results.length - failed.length;
  console.log(`\n${passed}/${results.length} checks passed.`);
  if (failed.length > 0) {
    console.log("\nFailures:");
    for (const entry of failed) console.log(` - ${entry.name}${entry.detail ? ` :: ${entry.detail}` : ""}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
});
