import { existsSync, globSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DRIZZLE_CONFIG = fileURLToPath(new URL("../drizzle.config.ts", import.meta.url));

export type Journal = { entries: { idx: number; tag: string }[] };

export type Snapshot = Record<string, unknown> & { id: string; prevId: string };

export type LoadedSchema = { schema: Record<string, unknown>; duplicates: string[]; out: string };

export async function loadSchema(configPath: string = DRIZZLE_CONFIG): Promise<LoadedSchema> {
  const root = dirname(resolve(configPath));
  const { default: config } = (await import(resolve(configPath))) as {
    default: { schema: string | string[]; out: string };
  };
  const patterns = Array.isArray(config.schema) ? config.schema : [config.schema];
  const files = [...new Set(patterns.flatMap((pattern) => globSync(pattern, { cwd: root })))].sort();
  const schema: Record<string, unknown> = {};
  const duplicates: string[] = [];
  for (const file of files) {
    const exports = (await import(resolve(root, file))) as Record<string, unknown>;
    for (const [name, value] of Object.entries(exports)) {
      if (name in schema && schema[name] !== value) {
        duplicates.push(`${file} exports ${name}, already exported by another schema file`);
      }
      schema[name] = value;
    }
  }
  return { schema, duplicates, out: resolve(root, config.out) };
}

export function readJournal(out: string): Journal {
  return JSON.parse(readFileSync(join(out, "meta", "_journal.json"), "utf8")) as Journal;
}

export function snapshotPath(out: string, idx: number): string {
  return join(out, "meta", `${String(idx).padStart(4, "0")}_snapshot.json`);
}

export function readLastSnapshot(out: string): Snapshot | undefined {
  const last = readJournal(out).entries.at(-1);
  if (!last || !existsSync(snapshotPath(out, last.idx))) {
    return undefined;
  }
  return JSON.parse(readFileSync(snapshotPath(out, last.idx), "utf8")) as Snapshot;
}

export const PENDING_SQL_ORDER: readonly string[] = [];

const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

const PENDING_SQL_GLOBS = ["src/*/*.pending.sql", "src/enterprise/*/*.pending.sql"];

export function pendingSqlPath(root: string, feature: string): string {
  return join(root, "src", feature, `${basename(feature)}.pending.sql`);
}

export function findPendingSqlFiles(root: string): string[] {
  return globSync(PENDING_SQL_GLOBS, { cwd: root })
    .map((file) => join(root, file))
    .sort();
}

function pendingSqlFiles(root: string): string[] {
  const found = globSync(PENDING_SQL_GLOBS, { cwd: root }).map((file) => file.split(/[\\/]/).slice(1, -1).join("/"));
  const unknown = found.filter((feature) => !PENDING_SQL_ORDER.includes(feature));
  if (unknown.length > 0) {
    throw new Error(`pending SQL of ${unknown.join(", ")} is not in PENDING_SQL_ORDER`);
  }
  return PENDING_SQL_ORDER.filter((feature) => found.includes(feature)).map((feature) => pendingSqlPath(root, feature));
}

export function readPendingSql(root: string): string[] {
  return pendingSqlFiles(root)
    .flatMap((file) => readFileSync(file, "utf8").split(STATEMENT_BREAKPOINT))
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}
