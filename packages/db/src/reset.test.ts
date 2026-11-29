import assert from "node:assert/strict";
import { test } from "node:test";
import { MIGRATIONS_FOLDER } from "./migrate.ts";
import { assertLocalDatabase, resetDatabase } from "./reset.ts";
import { readJournal } from "./schema-files.ts";
import { createTestDatabase } from "./testing/database.ts";

test("reset drops every table and leaves the database migrated", async () => {
  const database = await createTestDatabase("reset");
  try {
    await database.sql`create table leftovers (id text primary key)`;
    await resetDatabase(database.url);
    const tables = await database.sql<{ name: string }[]>`select table_schema || '.' || table_name as name
      from information_schema.tables where table_schema in ('public', 'drizzle')`;
    const names = tables.map((table) => table.name);
    assert.equal(names.includes("public.leftovers"), false);
    assert.equal(names.includes("drizzle.__drizzle_migrations"), true);
    const [applied] = await database.sql<{ count: number }[]>`select count(*)::int as count
      from drizzle.__drizzle_migrations`;
    assert.equal(applied?.count, readJournal(MIGRATIONS_FOLDER).entries.length);
  } finally {
    await database.drop();
  }
});

test("reset refuses a database on another machine or with another name", async () => {
  await assert.rejects(resetDatabase("postgres://app:secret@db.example.test:5432/app_test"), /on this machine/);
  await assert.rejects(resetDatabase("postgres://app:secret@127.0.0.1:5432/production"), /ends in _test/);
});

test("seed:dev refuses a remote host or a database that is not marquekey or *_test before connecting", () => {
  assert.throws(
    () => assertLocalDatabase("postgres://app:secret@db.example.test:5432/marquekey", "seed:dev"),
    /seed:dev only runs against a database on this machine/,
  );
  assert.throws(
    () => assertLocalDatabase("postgres://app:secret@127.0.0.1:5432/production", "seed:dev"),
    /seed:dev only runs against the marquekey database/,
  );
  assert.doesNotThrow(() => assertLocalDatabase("postgres://app:secret@localhost:5432/marquekey", "seed:dev"));
});
