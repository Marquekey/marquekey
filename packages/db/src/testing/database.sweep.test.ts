import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { singleConnection, withConnection } from "../client.ts";
import { sweepStaleTestDatabases, testDatabaseComment } from "./database.ts";

const BASE = process.env.DATABASE_URL ?? "postgres://marquekey:marquekey@127.0.0.1:55432/marquekey_test";
const NOW = new Date();
const OLD = new Date(NOW.getTime() - 3 * 60 * 60 * 1000);

function urlOf(name: string): string {
  const url = new URL(BASE);
  url.pathname = `/${name}`;
  return url.toString();
}

async function existing(names: string[]): Promise<string[]> {
  return withConnection(BASE, async (admin) =>
    (await admin<{ name: string }[]>`select datname as name from pg_database where datname = any(${names})`)
      .map(({ name }) => name)
      .sort(),
  );
}

test("the sweep drops only stale, unconnected databases of its own prefix", async () => {
  const owner = `${new URL(BASE).pathname.slice(1).replace(/_test$/, "")}_sweep${randomUUID().slice(0, 8)}`;
  const databases = {
    stale: { name: `${owner}_a_test`, owner, createdAt: OLD },
    recent: { name: `${owner}_b_test`, owner, createdAt: NOW },
    connected: { name: `${owner}_c_test`, owner, createdAt: OLD },
    longerPrefix: { name: `${owner}_x_d_test`, owner: `${owner}_x`, createdAt: OLD },
    otherPrefix: { name: `${owner.replace("_sweep", "_other")}_e_test`, owner: "marquekey_other", createdAt: OLD },
  };
  const names = Object.values(databases).map(({ name }) => name);
  await withConnection(BASE, async (admin) => {
    for (const { name, owner: databaseOwner, createdAt } of Object.values(databases)) {
      await admin.unsafe(`create database ${name}`);
      await admin.unsafe(`comment on database ${name} is '${testDatabaseComment(databaseOwner, createdAt)}'`);
    }
  });
  const connection = singleConnection(urlOf(databases.connected.name));
  try {
    await connection`select 1`;
    const dropped = await sweepStaleTestDatabases(BASE, owner, { now: NOW });
    assert.deepEqual(dropped, [databases.stale.name]);
    assert.deepEqual(await existing(names), names.filter((name) => name !== databases.stale.name).sort());
  } finally {
    await connection.end({ timeout: 5 });
    await withConnection(BASE, async (admin) => {
      for (const name of names) {
        await admin.unsafe(`drop database if exists ${name} with (force)`);
      }
    });
  }
});

test("a database without the test comment is never swept", async () => {
  const owner = `${new URL(BASE).pathname.slice(1).replace(/_test$/, "")}_sweep${randomUUID().slice(0, 8)}`;
  const name = `${owner}_bare_test`;
  await withConnection(BASE, (admin) => admin.unsafe(`create database ${name}`));
  try {
    assert.deepEqual(await sweepStaleTestDatabases(BASE, owner, { now: NOW, staleAfterMs: 0 }), []);
    assert.deepEqual(await existing([name]), [name]);
  } finally {
    await withConnection(BASE, (admin) => admin.unsafe(`drop database if exists ${name} with (force)`));
  }
});
