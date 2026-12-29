#!/usr/bin/env node
// Focused unit checks for configuration helpers that do not need a server.
// Run with: npm run test:unit
import { createRequire } from "node:module";
import { connectionStringWithoutSslMode, pgSslOption } from "../src/lib/db-ssl.ts";

const require = createRequire(import.meta.url);
const ConnectionParameters = require("pg/lib/connection-parameters");

const results = [];
function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  results.push({ name, ok });
  if (!ok) console.log(`FAIL  ${name}${detail ? ` :: ${detail}` : ""}`);
}

const prodRemote = "postgresql://user:pass@db.example.com:5432/app";
const prodLocal = "postgresql://user:pass@127.0.0.1:5432/app";

check(
  "production remote host defaults to verified TLS",
  pgSslOption(prodRemote, { NODE_ENV: "production" })?.rejectUnauthorized === true,
  JSON.stringify(pgSslOption(prodRemote, { NODE_ENV: "production" })),
);
check(
  "sslmode=require verifies the server certificate (not rejectUnauthorized:false)",
  pgSslOption(`${prodRemote}?sslmode=require`, { NODE_ENV: "production" })?.rejectUnauthorized === true,
  JSON.stringify(pgSslOption(`${prodRemote}?sslmode=require`, { NODE_ENV: "production" })),
);
check(
  "sslmode=verify-full verifies the server certificate",
  pgSslOption(`${prodRemote}?sslmode=verify-full`, { NODE_ENV: "production" })?.rejectUnauthorized === true,
);
check(
  "sslmode=disable opts out of TLS",
  pgSslOption(`${prodRemote}?sslmode=disable`, { NODE_ENV: "production" }) === false,
);
check(
  "DATABASE_SSL_MODE=disable opts out of TLS",
  pgSslOption(prodRemote, { NODE_ENV: "production", DATABASE_SSL_MODE: "disable" }) === false,
);
check(
  "local development without sslmode leaves TLS unset",
  pgSslOption(prodLocal, { NODE_ENV: "development" }) === undefined,
  JSON.stringify(pgSslOption(prodLocal, { NODE_ENV: "development" })),
);
check(
  "local production connection without sslmode leaves TLS unset",
  pgSslOption(prodLocal, { NODE_ENV: "production" }) === undefined,
);
const withCa = pgSslOption(prodRemote, {
  NODE_ENV: "production",
  DATABASE_SSL_CA: "-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----",
});
check(
  "DATABASE_SSL_CA is passed as the trusted CA bundle",
  withCa?.rejectUnauthorized === true && typeof withCa.ca === "string" && withCa.ca.includes("\nabc\n"),
  JSON.stringify(withCa),
);
check(
  "No SSL configuration ever disables certificate verification",
  !JSON.stringify(pgSslOption(prodRemote, { NODE_ENV: "production", DATABASE_SSL_MODE: "no-verify" })).includes("false"),
);

const requireUrl = `${prodRemote}?sslmode=require`;
const stripped = connectionStringWithoutSslMode(requireUrl);
check("connectionStringWithoutSslMode removes sslmode", !/sslmode=/i.test(stripped), stripped);
const connectionParams = new ConnectionParameters({
  connectionString: stripped,
  ssl: pgSslOption(requireUrl, { NODE_ENV: "production" }),
});
check(
  "pg ConnectionParameters keeps rejectUnauthorized:true with sslmode=require input",
  connectionParams.ssl && connectionParams.ssl.rejectUnauthorized === true,
  JSON.stringify(connectionParams.ssl),
);
const rawParams = new ConnectionParameters({
  connectionString: requireUrl,
  ssl: pgSslOption(requireUrl, { NODE_ENV: "production" }),
});
check(
  "pg ConnectionParameters never ends up with rejectUnauthorized:false",
  Boolean(rawParams.ssl) && rawParams.ssl.rejectUnauthorized !== false,
  JSON.stringify(rawParams.ssl),
);

const failed = results.filter((entry) => !entry.ok);
const passed = results.length - failed.length;
console.log(`${passed}/${results.length} unit checks passed.`);
if (failed.length > 0) process.exitCode = 1;
