import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { withConnection } from "../client.ts";

const ROOT_MIGRATIONS_LOCK = 727_201;
const ROOT_MIGRATIONS_FOLDER = fileURLToPath(new URL("../../root-migrations", import.meta.url));
export const ROOT_DRIZZLE_CONFIG = fileURLToPath(new URL("../../root.drizzle.config.ts", import.meta.url));

export function hasRootMigrations(): boolean {
  return existsSync(join(ROOT_MIGRATIONS_FOLDER, "meta", "_journal.json"));
}

export async function runRootMigrations(url: string) {
  if (!hasRootMigrations()) {
    throw new Error("the root app has no generated migrations; run bun run db:generate");
  }
  await withConnection(url, async (client) => {
    await client`select pg_advisory_lock(${ROOT_MIGRATIONS_LOCK})`;
    try {
      await migrate(drizzle(client), { migrationsFolder: ROOT_MIGRATIONS_FOLDER });
    } finally {
      await client`select pg_advisory_unlock(${ROOT_MIGRATIONS_LOCK})`.catch(() => {});
    }
  });
}
