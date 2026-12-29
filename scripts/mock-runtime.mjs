#!/usr/bin/env node
// Local stub runtime for Aadi X Host contract tests.
//
// This is NOT a hosting backend: it keeps apps/deployments in memory and only
// implements the locked v1 contract (tenant header, string errors, idempotency,
// ownership 404s). Use it to test the dashboard adapter without a VPS.
//
// Run standalone:
//   PORT=4020 RUNTIME_API_TOKEN=dev-token node scripts/mock-runtime.mjs
// Or import:
//   import { createMockRuntime } from "./mock-runtime.mjs";
import http from "node:http";
import { pathToFileURL } from "node:url";

function json(res, status, body, extraHeaders = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(undefined);
      }
    });
    req.on("error", reject);
  });
}

/** @param {{ token?: string, port?: number, host?: string }} options */
export function createMockRuntime(options = {}) {
  const token = options.token || process.env.RUNTIME_API_TOKEN || "dev-runtime-token";
  const state = {
    apps: new Map(),
    deployments: new Map(),
    requests: [],
    idempotency: new Map(),
    errorRule: null,
    leakForeignApps: false,
    leakEnvironment: false,
    leakScalarToken: false,
    healthOk: true,
    seq: 0,
  };

  function nextId(prefix) {
    state.seq += 1;
    return `${prefix}_${String(state.seq).padStart(4, "0")}`;
  }

  function publicApp(app) {
    const view = {
      id: app.id,
      name: app.name,
      status: app.status,
      runtime: app.runtime,
      publicUrl: app.publicUrl,
      rootDirectory: app.rootDirectory,
      buildCommand: app.buildCommand,
      startCommand: app.startCommand,
      resources: app.resources,
      createdAt: app.createdAt,
    };
    // Only used by tests to prove the proxy strips secret-bearing fields.
    if (state.leakEnvironment) view.environment = app.environment;
    if (state.leakScalarToken) {
      view.access_token = "gho_scalar_leak_token_1234567890";
      view.token = "sk_live_scalar_secret_token_123456";
    }
    return view;
  }

  function ownApp(tenantId, appId) {
    const app = state.apps.get(appId);
    if (!app || app.tenantId !== tenantId) return null;
    return app;
  }

  function ownDeployment(tenantId, deploymentId) {
    const dep = state.deployments.get(deploymentId);
    if (!dep || dep.tenantId !== tenantId) return null;
    return dep;
  }

  async function handle(req, res) {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const method = req.method || "GET";
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      headers[key.toLowerCase()] = Array.isArray(value) ? value.join(",") : String(value ?? "");
    }
    const body = ["POST", "PATCH", "PUT", "DELETE"].includes(method) ? await readBody(req) : null;

    // ----- test control endpoints (not part of the contract) -----
    if (pathname.startsWith("/__test/")) {
      if (headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: "Unauthorized." });
      if (pathname === "/__test/requests" && method === "GET") {
        return json(res, 200, { requests: state.requests });
      }
      if (pathname === "/__test/state" && method === "GET") {
        return json(res, 200, {
          apps: [...state.apps.values()],
          deployments: [...state.deployments.values()],
        });
      }
      if (pathname === "/__test/config" && method === "POST") {
        if (body && typeof body === "object") {
          if (typeof body.leakForeignApps === "boolean") state.leakForeignApps = body.leakForeignApps;
          if (typeof body.leakEnvironment === "boolean") state.leakEnvironment = body.leakEnvironment;
          if (typeof body.leakScalarToken === "boolean") state.leakScalarToken = body.leakScalarToken;
          if (typeof body.healthOk === "boolean") state.healthOk = body.healthOk;
          if (body.seedForeignApp && typeof body.seedForeignApp === "object") {
            const id = typeof body.seedForeignApp.id === "string" ? body.seedForeignApp.id : nextId("app");
            state.apps.set(id, {
              id,
              tenantId: typeof body.seedForeignApp.tenantId === "string" ? body.seedForeignApp.tenantId : "foreign-tenant",
              name: typeof body.seedForeignApp.name === "string" ? body.seedForeignApp.name : "foreign-app",
              status: "running",
              runtime: "node",
              publicUrl: `https://${id}.example.invalid`,
              rootDirectory: "/",
              buildCommand: "",
              startCommand: "",
              resources: {},
              environment: {},
              createdAt: new Date().toISOString(),
            });
          }
        }
        return json(res, 200, {
          leakForeignApps: state.leakForeignApps,
          leakScalarToken: state.leakScalarToken,
          healthOk: state.healthOk,
        });
      }
      if (pathname === "/__test/error" && method === "POST") {
        if (
          body &&
          typeof body === "object" &&
          typeof body.method === "string" &&
          typeof body.pathRegex === "string" &&
          typeof body.status === "number"
        ) {
          state.errorRule = {
            method: String(body.method),
            pattern: new RegExp(body.pathRegex),
            status: body.status,
            body: body.body ?? { error: "Injected runtime failure." },
          };
        } else {
          state.errorRule = null;
        }
        return json(res, 200, { errorRule: Boolean(state.errorRule) });
      }
      return json(res, 404, { error: "Unknown test endpoint." });
    }

    // ----- contract endpoints -----
    if (!pathname.startsWith("/v1/") && pathname !== "/v1") {
      return json(res, 404, { error: "Not found." });
    }
    const route = pathname.replace(/^\/v1\/?/, "");
    const record = {
      at: Date.now(),
      method,
      path: `/${route}`,
      headers,
      body,
      hadTenantHeader: Boolean(headers["x-aadi-tenant-id"]),
      tenantId: headers["x-aadi-tenant-id"] || null,
      githubToken: headers["x-source-github-token"] || null,
      idempotencyKey: headers["idempotency-key"] || null,
    };
    state.requests.push(record);

    if (headers.authorization !== `Bearer ${token}`) {
      return json(res, 401, { error: "Unauthorized." });
    }

    // Injected failure (used to verify the proxy normalises upstream errors).
    if (state.errorRule && state.errorRule.method === method && state.errorRule.pattern.test(route)) {
      return json(res, state.errorRule.status, state.errorRule.body);
    }

    if (route === "health" && method === "GET") {
      return json(res, 200, {
        ok: state.healthOk,
        service: "aadi-x-runtime-stub",
        version: "v1",
        time: new Date().toISOString(),
      });
    }
    if (route === "capabilities" && method === "GET") {
      return json(res, 200, {
        runtimes: ["node", "python", "static"],
        limits: { maxApps: 5, maxCpu: 0.5, maxMemoryMb: 512, maxDiskMb: 1024 },
        features: { logs: true, metrics: true, deployments: true },
      });
    }

    const tenantId = (headers["x-aadi-tenant-id"] || "").trim();
    if (!tenantId) return json(res, 400, { error: "Tenant header is required." });

    const idempotencyKey = headers["idempotency-key"] || "";
    const isIdempotentCreate =
      method === "POST" && /^apps\/[^/]+\/(deployments|domains)$/.test(route);
    if (isIdempotentCreate && idempotencyKey) {
      const key = `${tenantId}|${method}|${route}|${idempotencyKey}`;
      const replay = state.idempotency.get(key);
      if (replay) return json(res, replay.status, replay.body);
    }

    if (route === "apps" && method === "GET") {
      const apps = [...state.apps.values()].filter((app) => app.tenantId === tenantId);
      if (state.leakForeignApps) {
        for (const app of state.apps.values()) {
          if (app.tenantId !== tenantId && !apps.includes(app)) apps.push(app);
        }
      }
      return json(res, 200, { apps: apps.map(publicApp) });
    }

    if (route === "apps" && method === "POST") {
      if (idempotencyKey) {
        const key = `${tenantId}|${method}|${route}|${idempotencyKey}`;
        const replay = state.idempotency.get(key);
        if (replay) return json(res, replay.status, replay.body);
      }
      const input = body && typeof body === "object" ? body : {};
      const id = nextId("app");
      const app = {
        id,
        tenantId,
        name: typeof input.name === "string" ? input.name : "unnamed",
        status: "created",
        runtime: typeof input.runtime === "string" ? input.runtime : "auto",
        publicUrl: null,
        rootDirectory: typeof input.rootDirectory === "string" ? input.rootDirectory : "/",
        buildCommand: typeof input.buildCommand === "string" ? input.buildCommand : "",
        startCommand: typeof input.startCommand === "string" ? input.startCommand : "",
        resources: input.resources && typeof input.resources === "object" ? input.resources : {},
        environment: input.environment && typeof input.environment === "object" ? input.environment : {},
        source: input.source ?? null,
        createdAt: new Date().toISOString(),
      };
      state.apps.set(id, app);
      const responseBody = { app: { id, status: "created" } };
      if (idempotencyKey) {
        state.idempotency.set(`${tenantId}|${method}|${route}|${idempotencyKey}`, {
          status: 201,
          body: responseBody,
        });
      }
      return json(res, 201, responseBody);
    }

    let match = route.match(/^apps\/([^/]+)$/);
    if (match) {
      const appId = match[1];
      const app = ownApp(tenantId, appId);
      if (!app) return json(res, 404, { error: "Application not found." });
      if (method === "GET") return json(res, 200, { app: publicApp(app) });
      if (method === "PATCH") {
        const input = body && typeof body === "object" ? body : {};
        // Environment is deliberately rejected here; use PUT /apps/{id}/env.
        if ("environment" in input) return json(res, 400, { error: "Use the env endpoint for environment values." });
        if (typeof input.rootDirectory === "string") app.rootDirectory = input.rootDirectory;
        if (typeof input.buildCommand === "string") app.buildCommand = input.buildCommand;
        if (typeof input.startCommand === "string") app.startCommand = input.startCommand;
        if (typeof input.runtime === "string") app.runtime = input.runtime;
        return json(res, 200, { ok: true, app: publicApp(app) });
      }
      if (method === "DELETE") {
        state.apps.delete(appId);
        for (const [depId, dep] of state.deployments) if (dep.appId === appId) state.deployments.delete(depId);
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      return json(res, 405, { error: "Method not allowed." });
    }

    match = route.match(/^apps\/([^/]+)\/(deployments|logs|metrics|env|domains|start|stop|restart)$/);
    if (match) {
      const appId = match[1];
      const action = match[2];
      const app = ownApp(tenantId, appId);
      if (!app) return json(res, 404, { error: "Application not found." });

      if (action === "deployments" && method === "GET") {
        const deployments = [...state.deployments.values()]
          .filter((dep) => dep.appId === appId)
          .map((dep) => ({
            id: dep.id,
            status: dep.status,
            createdAt: dep.createdAt,
            url: dep.url,
          }));
        return json(res, 200, { deployments });
      }
      if (action === "deployments" && method === "POST") {
        const id = nextId("dep");
        const dep = {
          id,
          appId,
          tenantId,
          status: "queued",
          createdAt: new Date().toISOString(),
          url: null,
          logs: [`queued deployment ${id} for ${app.name}`],
        };
        state.deployments.set(id, dep);
        app.status = "deploying";
        const responseBody = { deployment: { id, status: "queued", createdAt: dep.createdAt } };
        if (idempotencyKey) {
          state.idempotency.set(`${tenantId}|${method}|${route}|${idempotencyKey}`, {
            status: 202,
            body: responseBody,
          });
        }
        return json(res, 202, responseBody);
      }
      if (action === "logs" && method === "GET") {
        return json(res, 200, {
          logs: [
            `stub runtime log for app ${appId}`,
            `tenant header received: ${tenantId ? "yes" : "no"}`,
          ],
        });
      }
      if (action === "metrics" && method === "GET") {
        return json(res, 200, {
          cpuPercent: 12.5,
          memoryMb: 64,
          memoryLimitMb: typeof app.resources.memoryMb === "number" ? app.resources.memoryMb : 512,
          diskMb: 128,
          diskLimitMb: typeof app.resources.diskMb === "number" ? app.resources.diskMb : 1024,
          uptimeSeconds: 300,
        });
      }
      if (action === "env" && method === "GET") {
        return json(res, 200, { keys: Object.keys(app.environment || {}).sort() });
      }
      if (action === "env" && method === "PUT") {
        const input = body && typeof body === "object" ? body : {};
        if (!input.environment || typeof input.environment !== "object" || Array.isArray(input.environment)) {
          return json(res, 400, { error: "environment must be an object of KEY: value pairs." });
        }
        for (const [key, value] of Object.entries(input.environment)) {
          if (typeof value !== "string") return json(res, 400, { error: `Environment variable ${key} must be a string.` });
        }
        app.environment = { ...input.environment };
        return json(res, 200, { ok: true, keys: Object.keys(app.environment).sort() });
      }
      if (action === "domains" && method === "GET") return json(res, 200, { domains: [] });
      if (action === "domains" && method === "POST") {
        return json(res, 201, { domain: { id: nextId("dom"), status: "pending" } });
      }
      if (["start", "stop", "restart"].includes(action) && method === "POST") {
        app.status = action === "stop" ? "stopped" : "running";
        return json(res, 200, { ok: true, status: app.status });
      }
      return json(res, 405, { error: "Method not allowed." });
    }

    match = route.match(/^deployments\/([^/]+)(\/logs)?$/);
    if (match) {
      const depId = match[1];
      const isLogs = Boolean(match[2]);
      const dep = ownDeployment(tenantId, depId);
      if (!dep) return json(res, 404, { error: "Deployment not found." });
      if (method !== "GET") return json(res, 405, { error: "Method not allowed." });
      if (isLogs) return json(res, 200, { logs: dep.logs || [] });
      return json(res, 200, {
        deployment: { id: dep.id, status: dep.status, createdAt: dep.createdAt, url: dep.url },
      });
    }

    return json(res, 404, { error: "Not found." });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!res.headersSent) {
        json(res, 500, { error: error instanceof Error ? error.message : "Stub runtime error." });
      } else {
        res.end();
      }
    });
  });

  return {
    server,
    state,
    token,
    async listen(port = options.port ?? 0, host = options.host ?? "127.0.0.1") {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolve);
      });
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      return { port: actualPort, url: `http://${host}:${actualPort}/v1` };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runtime = createMockRuntime();
  const port = Number(process.env.PORT) || 4020;
  runtime
    .listen(port)
    .then(({ url }) => {
      console.log(`Stub runtime listening on ${url}`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
