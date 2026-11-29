import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { withConnection } from "../client.ts";
import { hasRootMigrations, ROOT_DRIZZLE_CONFIG, runRootMigrations } from "../root/root.migrate.ts";
import { loadSchema, readLastSnapshot } from "../schema-files.ts";
import { applyStatements } from "./ddl.ts";

export async function migrateRootForTests(url: string) {
  const { schema, out } = await loadSchema(ROOT_DRIZZLE_CONFIG);
  const migrated = hasRootMigrations() ? readLastSnapshot(out) : undefined;
  if (hasRootMigrations()) {
    await runRootMigrations(url);
  }
  const pending = await generateMigration(
    (migrated ?? generateDrizzleJson({})) as ReturnType<typeof generateDrizzleJson>,
    generateDrizzleJson(schema),
  );
  await withConnection(url, (sql) => applyStatements(sql, pending));
}
