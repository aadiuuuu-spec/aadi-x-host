import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

declare global {
  var __aadiHostPool: Pool | undefined;
}

function sslOption(connectionString: string) {
  // Honour sslmode=... when it is present in the URL (pg parses it itself).
  if (/sslmode=/i.test(connectionString)) return undefined;
  if (process.env.NODE_ENV === "production" && !/localhost|127\.0\.0\.1/i.test(connectionString)) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export function databaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPool(): Pool {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is not configured.");
  if (!global.__aadiHostPool) {
    global.__aadiHostPool = new Pool({
      connectionString: url,
      max: Number(process.env.DATABASE_POOL_MAX) || 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ssl: sslOption(url),
    });
  }
  return global.__aadiHostPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<QueryResult<T>> {
  return getPool().query<T>(text, params as never[]);
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      /* ignore rollback failure */
    }
    throw error;
  } finally {
    client.release();
  }
}
