import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";

const SOURCE = fileURLToPath(new URL(".", import.meta.url));
const JOURNAL = fileURLToPath(new URL("../migrations/meta/_journal.json", import.meta.url));

export async function vendorTables(): Promise<PgTable[]> {
  const tables = new Map<string, PgTable>();
  for (const file of globSync(["*/*.schema.ts", "enterprise/*/*.schema.ts"], { cwd: SOURCE }).sort()) {
    const exports = (await import(`${SOURCE}/${file}`)) as Record<string, unknown>;
    for (const value of Object.values(exports)) {
      if (!is(value, PgTable)) {
        continue;
      }
      const config = getTableConfig(value);
      if (config.columns.some((column) => column.name === "vendor_id")) {
        tables.set(config.name, value);
      }
    }
  }
  return [...tables.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, table]) => table);
}

export function schemaVersion(): number {
  const journal = JSON.parse(readFileSync(JOURNAL, "utf8")) as { entries: { idx: number }[] };
  return (journal.entries.at(-1)?.idx ?? -1) + 1;
}
