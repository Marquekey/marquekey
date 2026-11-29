import type { Db } from "@marquekey/db";
import { instanceKek } from "@marquekey/db/instance";
import { vendorKek } from "@marquekey/db/vendors";
import { and, asc, eq, max, notInArray } from "drizzle-orm";
import { dataKeyAad, type Executor, insertDataKey, KeyEncryptionKeys, type SecretScope } from "./crypto.ts";

const UNWRAPPED_STATUSES: ("lost" | "destroyed")[] = ["lost", "destroyed"];

interface WrappedRow {
  scope: SecretScope;
  version: number;
  wrappedDek: string;
}

async function wrappedRows(db: Executor, forUpdate: boolean): Promise<WrappedRow[]> {
  const vendorQuery = db
    .select({ vendorId: vendorKek.vendorId, version: vendorKek.version, wrappedDek: vendorKek.wrappedDek })
    .from(vendorKek)
    .where(notInArray(vendorKek.status, UNWRAPPED_STATUSES))
    .orderBy(asc(vendorKek.vendorId), asc(vendorKek.version));
  const instanceQuery = db
    .select({ version: instanceKek.version, wrappedDek: instanceKek.wrappedDek })
    .from(instanceKek)
    .where(notInArray(instanceKek.status, UNWRAPPED_STATUSES))
    .orderBy(asc(instanceKek.version));
  const [vendorRows, instanceRows] = forUpdate
    ? [await vendorQuery.for("update"), await instanceQuery.for("update")]
    : [await vendorQuery, await instanceQuery];
  return [
    ...vendorRows.map((row) => ({
      scope: { vendorId: row.vendorId },
      version: row.version,
      wrappedDek: row.wrappedDek,
    })),
    ...instanceRows.map((row) => ({ scope: "instance" as const, version: row.version, wrappedDek: row.wrappedDek })),
  ];
}

async function storeWrapped(db: Executor, row: WrappedRow, wrappedDek: string) {
  if (row.scope === "instance") {
    await db.update(instanceKek).set({ wrappedDek }).where(eq(instanceKek.version, row.version));
    return;
  }
  await db
    .update(vendorKek)
    .set({ wrappedDek })
    .where(and(eq(vendorKek.vendorId, row.scope.vendorId), eq(vendorKek.version, row.version)));
}

export async function rewrapDataKeys(db: Db, keks: KeyEncryptionKeys): Promise<{ rewrapped: number }> {
  return db.transaction(async (tx) => {
    const rows = await wrappedRows(tx, true);
    for (const row of rows) {
      const aad = dataKeyAad(row.scope, row.version);
      const dek = new Uint8Array(await keks.unwrap(row.wrappedDek, aad));
      await storeWrapped(tx, row, await keks.wrap(dek, aad));
    }
    return { rewrapped: rows.length };
  });
}

export async function dataKeysNeedingPrevious(db: Db, keks: KeyEncryptionKeys): Promise<string[]> {
  const pending: string[] = [];
  for (const row of await wrappedRows(db, false)) {
    const aad = dataKeyAad(row.scope, row.version);
    const opens = await keks.unwrap(row.wrappedDek, aad, { currentOnly: true }).then(
      () => true,
      () => false,
    );
    if (!opens) {
      pending.push(aad);
    }
  }
  return pending;
}

function opens(keks: KeyEncryptionKeys, scope: SecretScope, row: { version: number; wrappedDek: string }) {
  return keks.unwrap(row.wrappedDek, dataKeyAad(scope, row.version)).then(
    () => true,
    () => false,
  );
}

export async function keyEncryptionKeyOpensData(db: Executor, keks: KeyEncryptionKeys): Promise<boolean> {
  const [instance] = await db
    .select({ version: instanceKek.version, wrappedDek: instanceKek.wrappedDek })
    .from(instanceKek)
    .where(eq(instanceKek.status, "active"))
    .limit(1);
  if (instance && (await opens(keks, "instance", instance))) {
    return true;
  }
  const [vendor] = await db
    .select({ vendorId: vendorKek.vendorId, version: vendorKek.version, wrappedDek: vendorKek.wrappedDek })
    .from(vendorKek)
    .where(eq(vendorKek.status, "active"))
    .orderBy(asc(vendorKek.vendorId))
    .limit(1);
  if (!vendor) {
    return !instance;
  }
  return opens(keks, { vendorId: vendor.vendorId }, vendor);
}

async function activeRow(tx: Executor, scope: SecretScope) {
  if (scope === "instance") {
    const [row] = await tx
      .select({ version: instanceKek.version, wrappedDek: instanceKek.wrappedDek })
      .from(instanceKek)
      .where(eq(instanceKek.status, "active"))
      .for("update");
    return row ?? null;
  }
  const [row] = await tx
    .select({ version: vendorKek.version, wrappedDek: vendorKek.wrappedDek })
    .from(vendorKek)
    .where(and(eq(vendorKek.vendorId, scope.vendorId), eq(vendorKek.status, "active")))
    .for("update");
  return row ?? null;
}

async function lastVersion(tx: Executor, scope: SecretScope): Promise<number> {
  const [row] =
    scope === "instance"
      ? await tx.select({ version: max(instanceKek.version) }).from(instanceKek)
      : await tx
          .select({ version: max(vendorKek.version) })
          .from(vendorKek)
          .where(eq(vendorKek.vendorId, scope.vendorId));
  return row?.version ?? 0;
}

async function markLost(tx: Executor, scope: SecretScope, version: number) {
  if (scope === "instance") {
    await tx.update(instanceKek).set({ status: "lost" }).where(eq(instanceKek.version, version));
    return;
  }
  await tx
    .update(vendorKek)
    .set({ status: "lost" })
    .where(and(eq(vendorKek.vendorId, scope.vendorId), eq(vendorKek.version, version)));
}

export async function replaceLostDataKey(
  tx: Executor,
  keks: KeyEncryptionKeys,
  scope: SecretScope,
  at: Date,
  checkOnly = false,
): Promise<{ lostVersion: number; version: number } | "opens" | "missing"> {
  const active = await activeRow(tx, scope);
  if (!active) {
    return "missing";
  }
  if (await opens(keks, scope, active)) {
    return "opens";
  }
  const version = (await lastVersion(tx, scope)) + 1;
  if (checkOnly) {
    return { lostVersion: active.version, version };
  }
  await markLost(tx, scope, active.version);
  const dek = crypto.getRandomValues(new Uint8Array(32));
  await insertDataKey(tx, scope, version, await keks.wrap(dek, dataKeyAad(scope, version)), at);
  return { lostVersion: active.version, version };
}

export function keyEncryptionKeysOf(config: { MARQUEKEY_KEK: string; MARQUEKEY_KEK_PREVIOUS?: string | undefined }) {
  return new KeyEncryptionKeys(config.MARQUEKEY_KEK, config.MARQUEKEY_KEK_PREVIOUS);
}

export async function reportUnopenedDataKeys(deps: {
  db: Executor;
  config: Parameters<typeof keyEncryptionKeysOf>[0];
  log: (event: string) => void;
}) {
  const opens = await keyEncryptionKeyOpensData(deps.db, keyEncryptionKeysOf(deps.config));
  if (!opens) {
    deps.log("kek.opens_no_data_key");
  }
  return opens;
}
