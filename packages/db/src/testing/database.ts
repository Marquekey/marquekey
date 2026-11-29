import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import type { ReservedSql, Sql } from "postgres";
import { singleConnection, withConnection } from "../client.ts";
import { runMigrations } from "../migrate.ts";
import { PARTITIONED_TABLES } from "../schema.exceptions.ts";
import { loadSchema, readLastSnapshot, readPendingSql } from "../schema-files.ts";
import { applyStatements } from "./ddl.ts";

const DEV_TEST_DATABASE_URL = "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey_test";
const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));

const COMMENT_PREFIX = "marquekey-test";
const STALE_AFTER_MS = 2 * 60 * 60 * 1000;
const DATABASE_NAME = /^[a-z0-9_]{1,63}$/;
const sweeps = new Map<string, Promise<string[]>>();

export function testDatabaseComment(owner: string, createdAt: Date): string {
  return `${COMMENT_PREFIX} ${owner} ${createdAt.toISOString()}`;
}

export async function sweepStaleTestDatabases(
  adminUrl: string,
  owner: string,
  options: { now?: Date; staleAfterMs?: number } = {},
): Promise<string[]> {
  const cutoff = (options.now ?? new Date()).getTime() - (options.staleAfterMs ?? STALE_AFTER_MS);
  return withConnection(adminUrl, async (admin) => {
    const candidates = await admin<{ name: string; comment: string }[]>`
      select d.datname as name, shobj_description(d.oid, 'pg_database') as comment
      from pg_database d
      where shobj_description(d.oid, 'pg_database') like ${`${COMMENT_PREFIX} %`}
        and not exists (select 1 from pg_stat_activity a where a.datname = d.datname)`;
    const dropped: string[] = [];
    for (const { name, comment } of candidates) {
      const [, commentOwner, createdAt] = comment.split(" ");
      const stale = commentOwner === owner && Date.parse(createdAt ?? "") < cutoff;
      if (!stale || !DATABASE_NAME.test(name)) {
        continue;
      }
      const result = await admin.unsafe(`drop database if exists ${name}`).catch(() => undefined);
      if (result) {
        dropped.push(name);
      }
    }
    return dropped;
  });
}

export async function createTestDatabase(label: string, options: { template?: string } = {}) {
  const base = process.env.DATABASE_URL ?? DEV_TEST_DATABASE_URL;
  const baseName = new URL(base).pathname.slice(1);
  if (!baseName.endsWith("_test")) {
    throw new Error("tests must run with a DATABASE_URL whose database name ends in _test");
  }
  const owner = baseName.replace(/_test$/, "");
  const name = `${owner}_${label}_${randomUUID().replaceAll("-", "").slice(0, 12)}_test`;
  for (const database of [name, options.template ?? name]) {
    if (!DATABASE_NAME.test(database)) {
      throw new Error(`invalid test database name ${database}`);
    }
  }
  if (!sweeps.has(base)) {
    sweeps.set(
      base,
      sweepStaleTestDatabases(base, owner).catch(() => []),
    );
  }
  await sweeps.get(base);
  await withConnection(base, async (admin) => {
    await admin.unsafe(
      options.template ? `create database ${name} template ${options.template}` : `create database ${name}`,
    );
    await admin.unsafe(`comment on database ${name} is '${testDatabaseComment(owner, new Date())}'`);
  });
  const url = new URL(base);
  url.pathname = `/${name}`;
  const sql = singleConnection(url.toString());
  return {
    name,
    url: url.toString(),
    sql,
    drop: async () => {
      try {
        await sql.end({ timeout: 5 });
      } finally {
        await withConnection(base, (admin) => admin.unsafe(`drop database if exists ${name} with (force)`));
      }
    },
  };
}

export async function migrateForTests(url: string) {
  await runMigrations(url);
  const { schema, duplicates, out } = await loadSchema();
  if (duplicates.length > 0) {
    throw new Error(duplicates.join("\n"));
  }
  const migrated = (readLastSnapshot(out) ?? generateDrizzleJson({})) as ReturnType<typeof generateDrizzleJson>;
  const pending = await generateMigration(migrated, generateDrizzleJson(schema));
  await withConnection(url, async (sql) => {
    await applyStatements(sql, pending.map(partitionPendingTable));
    await applyStatements(sql, readPendingSql(PACKAGE_ROOT));
  });
}

function partitionPendingTable(statement: string): string {
  const table = /^CREATE TABLE (?:"public"\.)?"([a-z_]+)"/.exec(statement)?.[1];
  const partitioned = table ? PARTITIONED_TABLES[table] : undefined;
  if (!partitioned) {
    return statement;
  }
  return `${statement.replace(/;\s*$/, "")} PARTITION BY RANGE ("${partitioned.column}");`;
}

async function inTransaction<T>(sql: Sql, commit: boolean, run: (tx: ReservedSql) => Promise<T>): Promise<T> {
  const tx = Object.assign(await sql.reserve(), { options: sql.options });
  try {
    await tx`begin`;
    const result = await run(tx);
    await tx.unsafe(commit ? "commit" : "rollback");
    return result;
  } catch (error) {
    await tx`rollback`;
    throw error;
  } finally {
    tx.release();
  }
}

export function inRollback<T>(sql: Sql, run: (tx: ReservedSql) => Promise<T>): Promise<T> {
  return inTransaction(sql, false, run);
}

export function inCommit<T>(sql: Sql, run: (tx: ReservedSql) => Promise<T>): Promise<T> {
  return inTransaction(sql, true, run);
}
