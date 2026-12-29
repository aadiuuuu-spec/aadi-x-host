#!/usr/bin/env node
// Minimal plain-SQL migration runner for Aadi X Host.
// Usage:
//   node scripts/db-migrate.mjs up
//   node scripts/db-migrate.mjs status
//   node scripts/db-migrate.mjs down [name]
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "migrations");
const url = process.env.DATABASE_URL?.trim();

if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}

function sslFor(connectionString) {
  if (/sslmode=/i.test(connectionString)) return undefined;
  if (process.env.NODE_ENV === "production" && !/localhost|127\.0\.0\.1/.test(connectionString)) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

const client = new pg.Client({ connectionString: url, ssl: sslFor(url) });

function listMigrations() {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort();
}

async function ensureTable() {
  await client.query(`create table if not exists schema_migrations (
    name text primary key,
    applied_at timestamptz not null default now()
  )`);
}

async function applied() {
  const res = await client.query("select name from schema_migrations order by name");
  return res.rows.map((r) => r.name);
}

async function up() {
  const done = new Set(await applied());
  const pending = listMigrations().filter((f) => !done.has(f.replace(/\.sql$/, "")));
  if (pending.length === 0) {
    console.log("No pending migrations.");
    return;
  }
  for (const file of pending) {
    const name = file.replace(/\.sql$/, "");
    const sql = readFileSync(path.join(dir, file), "utf8");
    try {
      await client.query("begin");
      await client.query(sql);
      await client.query("insert into schema_migrations (name) values ($1)", [name]);
      await client.query("commit");
      console.log(`applied ${name}`);
    } catch (error) {
      await client.query("rollback");
      console.error(`failed ${name}: ${error.message}`);
      throw error;
    }
  }
}

async function down(target) {
  let name = target;
  if (!name) {
    const rows = await client.query("select name from schema_migrations order by applied_at desc limit 1");
    if (rows.rowCount === 0) {
      console.log("Nothing to roll back.");
      return;
    }
    name = rows.rows[0].name;
  }
  const file = path.join(dir, `${name}.down.sql`);
  if (!existsSync(file)) {
    console.error(`No down migration for ${name} (expected migrations/${name}.down.sql).`);
    process.exitCode = 1;
    return;
  }
  const sql = readFileSync(file, "utf8");
  await client.query("begin");
  await client.query(sql);
  await client.query("delete from schema_migrations where name = $1", [name]);
  await client.query("commit");
  console.log(`rolled back ${name}`);
}

async function status() {
  const done = new Set(await applied());
  const all = listMigrations();
  for (const file of all) {
    const name = file.replace(/\.sql$/, "");
    console.log(`${done.has(name) ? "applied" : "pending"}  ${name}`);
  }
  if (all.length === 0) console.log("No migration files found.");
}

const command = process.argv[2] || "up";
const arg = process.argv[3];

try {
  await client.connect();
  await ensureTable();
  if (command === "up") await up();
  else if (command === "status") await status();
  else if (command === "down") await down(arg);
  else {
    console.error(`Unknown command: ${command}. Use up | status | down [name].`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
