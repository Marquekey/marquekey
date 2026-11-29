import { createDb } from "@marquekey/db";
import { sql } from "drizzle-orm";
import type { DatabaseDumper } from "../infra/database-dump.ts";
import { chunksOf } from "../infra/files.ts";

interface TableDump {
  table: string;
  columns: string[];
  rows: unknown[];
}

async function tablesOf(db: ReturnType<typeof createDb>["db"]) {
  const tables = await db.execute<{ table: string }>(
    sql`select c.relname as "table" from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition order by c.relname`,
  );
  const result: { table: string; columns: string[] }[] = [];
  for (const { table } of tables) {
    const columns = await db.execute<{ column: string }>(
      sql`select column_name as "column" from information_schema.columns where table_schema = 'public' and table_name = ${table} and is_generated = 'NEVER' order by ordinal_position`,
    );
    result.push({ table, columns: columns.map((entry) => entry.column) });
  }
  return result;
}

export const jsonDumper: DatabaseDumper = {
  dump(databaseUrl) {
    const run = (async () => {
      const { db, close } = createDb(databaseUrl, { max: 1 });
      try {
        const dumps: TableDump[] = [];
        for (const { table, columns } of await tablesOf(db)) {
          const rows = await db.execute<{ row: unknown }>(
            sql`select to_jsonb(t) as row from ${sql.identifier(table)} t`,
          );
          dumps.push({ table, columns, rows: rows.map((entry) => entry.row) });
        }
        return new TextEncoder().encode(JSON.stringify(dumps));
      } finally {
        await close();
      }
    })();
    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        try {
          controller.enqueue(await run);
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    return { stream, done: run.then(() => undefined) };
  },
  async restore(databaseUrl, source, _timeoutMs, epilogue) {
    const parts: Uint8Array[] = [];
    for await (const chunk of chunksOf(source)) {
      parts.push(chunk);
    }
    const dumps = JSON.parse(Buffer.concat(parts).toString("utf8")) as TableDump[];
    const { db, close } = createDb(databaseUrl, { max: 1 });
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        for (const { table } of dumps) {
          await tx.execute(sql`truncate table ${sql.identifier(table)} cascade`);
        }
        for (const { table, columns, rows } of dumps) {
          if (rows.length === 0) {
            continue;
          }
          const list = sql.join(
            columns.map((column) => sql.identifier(column)),
            sql`, `,
          );
          await tx.execute(
            sql`insert into ${sql.identifier(table)} (${list}) select ${list} from jsonb_populate_recordset(null::${sql.identifier(table)}, ${JSON.stringify(rows)}::jsonb)`,
          );
        }
        await tx.execute(sql.raw(epilogue));
      });
    } finally {
      await close();
    }
  },
};
