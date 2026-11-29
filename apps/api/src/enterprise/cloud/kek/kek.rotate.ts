import { SECRET_COLUMNS } from "@marquekey/db";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { daysBefore } from "@marquekey/platform/time";
import { and, eq, getTableColumns, inArray, like, lte, notInArray, sql } from "drizzle-orm";
import { recordEvent } from "../../../audit/audit.service.ts";
import type { Deps } from "../../../infra/context.ts";
import { dataKeyAad, insertDataKey } from "../../../infra/crypto.ts";
import { failureOf } from "../../../infra/errors.ts";
import { keyEncryptionKeysOf } from "../../../infra/kek-rotation.ts";
import { instanceSetting, readSettings } from "../../../infra/settings.ts";
import { SEALED_COLUMNS, type SealedColumn, type SealedRow } from "./kek.columns.ts";

const DEK_BYTES = 32;
const KEK_TABLES = new Set(["vendor_kek", "instance_kek"]);
const CLOSED_VENDORS: ("deleting" | "deleted")[] = ["deleting", "deleted"];

export type RotationStart = { retiringVersion: number; version: number } | "missing" | "in_progress";

export async function startDekRotation(deps: Deps, vendorId: string): Promise<RotationStart> {
  return deps.db.transaction(async (tx) => {
    const rows = await tx
      .select({ version: vendorKek.version, status: vendorKek.status })
      .from(vendorKek)
      .where(eq(vendorKek.vendorId, vendorId))
      .for("update");
    const active = rows.find((row) => row.status === "active");
    if (!active) {
      return "missing";
    }
    if (rows.some((row) => row.status === "retiring")) {
      return "in_progress";
    }
    const at = deps.now();
    const version = Math.max(...rows.map((row) => row.version)) + 1;
    await tx
      .update(vendorKek)
      .set({ status: "retiring" })
      .where(and(eq(vendorKek.vendorId, vendorId), eq(vendorKek.version, active.version)));
    const dek = crypto.getRandomValues(new Uint8Array(DEK_BYTES));
    const wrapped = await keyEncryptionKeysOf(deps.config).wrap(dek, dataKeyAad({ vendorId }, version));
    await insertDataKey(tx, { vendorId }, version, wrapped, at);
    const data = { retiringVersion: active.version, version };
    await recordEvent(tx, { type: "system" }, { action: "data_key.rotated", vendorId, at, data });
    return data;
  });
}

function sealedWith(version: number): string {
  return `v2.${version}.%`;
}

function sameKey(column: SealedColumn, row: SealedRow) {
  return and(...column.key.map(({ field, column: key }) => eq(key, row[field])));
}

function columnsBesideValue(column: SealedColumn) {
  const { [column.field]: _value, ...others } = getTableColumns(column.table);
  return others;
}

async function sealedValueOf(deps: Deps, column: SealedColumn, row: SealedRow, version: number) {
  const [found] = await deps.db
    .select({ value: column.value })
    .from(column.table)
    .where(and(sameKey(column, row), like(column.value, sealedWith(version))))
    .limit(1);
  return found ? String(found.value) : null;
}

async function reencryptColumn(
  deps: Deps,
  column: SealedColumn,
  vendorId: string,
  version: number,
  batchSize: number,
): Promise<number> {
  const scope = { vendorId };
  let moved = 0;
  for (;;) {
    const rows: SealedRow[] = await deps.db
      .select(columnsBesideValue(column))
      .from(column.table)
      .where(and(eq(column.vendorId, vendorId), like(column.value, sealedWith(version))))
      .limit(batchSize);
    let progress = 0;
    for (const row of rows) {
      try {
        const sealed = await sealedValueOf(deps, column, row, version);
        if (sealed === null) {
          continue;
        }
        const aad = column.aad(row);
        const plaintext = await deps.secrets.open(deps.db, scope, sealed, aad);
        const fresh = await deps.secrets.seal(deps.db, scope, plaintext, aad);
        const updated = await deps.db
          .update(column.table)
          .set({ [column.field]: fresh })
          .where(and(sameKey(column, row), eq(column.value, sealed)))
          .returning({ value: column.value });
        progress += updated.length;
      } catch (error) {
        deps.log("cloud.dek.rotate.row_failed", { vendorId, column: column.name, version, ...failureOf(error) });
      }
    }
    moved += progress;
    if (progress === 0 || rows.length < batchSize) {
      return moved;
    }
  }
}

export async function vendorEncryptedColumns(deps: Deps): Promise<{ table: string; column: string }[]> {
  const rows = await deps.db.execute<{ table_name: string }>(
    sql`select table_name from information_schema.columns where table_schema = current_schema() and column_name = 'vendor_id'`,
  );
  const tenantTables = new Set(rows.map((row) => row.table_name));
  return Object.entries(SECRET_COLUMNS)
    .filter(([, kind]) => kind === "encrypted")
    .map(([name]) => {
      const [table = "", column = ""] = name.split(".");
      return { table, column };
    })
    .filter(({ table }) => tenantTables.has(table) && !KEK_TABLES.has(table));
}

async function stillSealedWith(deps: Deps, vendorId: string, version: number): Promise<string[]> {
  const remaining: string[] = [];
  for (const { table, column } of await vendorEncryptedColumns(deps)) {
    const rows = await deps.db.execute<{ found: boolean }>(
      sql`select exists (select 1 from ${sql.identifier(table)} where vendor_id = ${vendorId} and ${sql.identifier(column)} like ${sealedWith(version)}) as found`,
    );
    if (rows[0]?.found) {
      remaining.push(`${table}.${column}`);
    }
  }
  return remaining;
}

async function destroyRetired(deps: Deps, vendorId: string, version: number) {
  await deps.db.transaction(async (tx) => {
    const destroyed = await tx
      .update(vendorKek)
      .set({ status: "destroyed" })
      .where(and(eq(vendorKek.vendorId, vendorId), eq(vendorKek.version, version), eq(vendorKek.status, "retiring")))
      .returning({ version: vendorKek.version });
    if (destroyed.length > 0) {
      const at = deps.now();
      await recordEvent(tx, { type: "system" }, { action: "data_key.destroyed", vendorId, at, data: { version } });
    }
  });
}

export async function finishDekRotation(deps: Deps, vendorId: string): Promise<"destroyed" | "pending"> {
  const keys = await deps.db
    .select({ version: vendorKek.version, status: vendorKek.status, createdAt: vendorKek.createdAt })
    .from(vendorKek)
    .where(and(eq(vendorKek.vendorId, vendorId), inArray(vendorKek.status, ["active", "retiring"])));
  const active = keys.find((key) => key.status === "active");
  const retiring = keys.filter((key) => key.status === "retiring");
  if (!active) {
    return retiring.length === 0 ? "destroyed" : "pending";
  }
  const settings = await readSettings(deps.db, ["cloud.kek.rotateBatchSize", "cloud.kek.dekCacheSeconds"]);
  let pending = false;
  for (const { version } of retiring) {
    for (const column of SEALED_COLUMNS) {
      await reencryptColumn(deps, column, vendorId, version, settings["cloud.kek.rotateBatchSize"]);
    }
    const settled = active.createdAt.getTime() + settings["cloud.kek.dekCacheSeconds"] * 1000 <= deps.now().getTime();
    const remaining = await stillSealedWith(deps, vendorId, version);
    if (remaining.length > 0) {
      deps.log("cloud.dek.rotate.pending", { vendorId, version, columns: remaining });
    }
    if (!settled || remaining.length > 0) {
      pending = true;
      continue;
    }
    await destroyRetired(deps, vendorId, version);
  }
  return pending ? "pending" : "destroyed";
}

export async function runDekRotation(deps: Deps): Promise<{ started: number; destroyed: number; pending: number }> {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    return { started: 0, destroyed: 0, pending: 0 };
  }
  const days = await instanceSetting(deps.db, "cloud.kek.rotationDays");
  const due = await deps.db
    .select({ vendorId: vendorKek.vendorId })
    .from(vendorKek)
    .innerJoin(vendors, eq(vendors.id, vendorKek.vendorId))
    .where(
      and(
        eq(vendorKek.status, "active"),
        lte(vendorKek.createdAt, daysBefore(deps.now(), days)),
        notInArray(vendors.status, CLOSED_VENDORS),
      ),
    );
  let started = 0;
  for (const { vendorId } of due) {
    if (typeof (await startDekRotation(deps, vendorId)) === "object") {
      started += 1;
    }
  }
  const rotating = await deps.db
    .selectDistinct({ vendorId: vendorKek.vendorId })
    .from(vendorKek)
    .where(eq(vendorKek.status, "retiring"));
  let destroyed = 0;
  let pending = 0;
  for (const { vendorId } of rotating) {
    try {
      if ((await finishDekRotation(deps, vendorId)) === "destroyed") {
        destroyed += 1;
      } else {
        pending += 1;
      }
    } catch (error) {
      pending += 1;
      deps.log("cloud.dek.rotate.vendor_failed", { vendorId, ...failureOf(error) });
    }
  }
  return { started, destroyed, pending };
}
