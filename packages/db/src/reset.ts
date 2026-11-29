import { withConnection } from "./client.ts";
import { runMigrations } from "./migrate.ts";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function assertLocalDatabase(url: string, command: string) {
  const { hostname, pathname } = new URL(url);
  if (!LOCAL_HOSTS.has(hostname)) {
    throw new Error(`${command} only runs against a database on this machine`);
  }
  const database = pathname.slice(1);
  if (database !== "marquekey" && !database.endsWith("_test")) {
    throw new Error(`${command} only runs against the marquekey database or one whose name ends in _test`);
  }
}

export async function resetDatabase(url: string) {
  assertLocalDatabase(url, "db:reset");
  await withConnection(url, async (client) => {
    await client.unsafe("drop schema if exists drizzle cascade");
    await client.unsafe("drop schema if exists public cascade");
    await client.unsafe("create schema public");
  });
  await runMigrations(url);
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }
  await resetDatabase(url);
  console.log("database reset and migrated");
}
