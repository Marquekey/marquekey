import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { withConnection } from "./client.ts";

const MIGRATIONS_LOCK = 727_200;
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));
export const MIGRATION_FAILURE_PREFIX = "migrations failed: ";

export function migrationFailure(error: unknown): Error {
  let cause = error;
  while (cause instanceof Error && cause.cause instanceof Error) {
    cause = cause.cause;
  }
  const detail = (cause instanceof Error ? cause.message : String(cause)).replace(/\s+/g, " ").trim();
  return new Error(`${MIGRATION_FAILURE_PREFIX}${detail}`, { cause: error });
}

export async function runMigrations(url: string) {
  await withConnection(url, async (client) => {
    await client`select pg_advisory_lock(${MIGRATIONS_LOCK})`;
    try {
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    } catch (error) {
      throw migrationFailure(error);
    } finally {
      await client`select pg_advisory_unlock(${MIGRATIONS_LOCK})`.catch(() => {});
    }
  });
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is required");
  }
  await runMigrations(url);
  console.log("migrations applied");
}
