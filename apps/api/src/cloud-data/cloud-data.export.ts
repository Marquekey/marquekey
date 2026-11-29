import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { type DataScope, dataExports } from "@marquekey/db/cloud-data";
import { schemaVersion } from "@marquekey/db/tables";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays, addMinutes } from "@marquekey/platform/time";
import { and, eq, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { mayActInLive } from "../infra/authz.ts";
import type { Actor, Deps, Principal, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError, failureOf, isUniqueViolation, messageOf } from "../infra/errors.ts";
import { afterPosition, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import {
  EXPORT_FORMAT_VERSION,
  type ExportManifest,
  type SealingKey,
  sealArchive,
  tableEntry,
  tableFile,
} from "./cloud-data.archive.ts";
import { dataFiles, discardFile } from "./cloud-data.files.ts";
import { expireImports } from "./cloud-data.import.ts";
import {
  type ExportRow,
  exportKey,
  exportKeyAad,
  exportView,
  parseStoredKey,
  sealingKeyOf,
  sweepWorkDirectories,
  workDirectory,
} from "./cloud-data.service.ts";
import { exportedTables, type PortableTable, portableTables } from "./cloud-data.tables.ts";

const READ_BATCH = 1_000;
const SEALED_FILE = "sealed.tar.zst.age";
const SYSTEM: Actor = { type: "system" };
const EXPORTS_ORDER = { sort: dataExports.createdAt, id: dataExports.id, direction: "desc" } as const;

function exportInProgress() {
  return new AppError("export_in_progress", defineMessage("this vendor already has an export running"));
}

function exportNotFound() {
  return new AppError("not_found", defineMessage("this export does not exist or is not ready"));
}

export async function createExport(
  deps: Deps,
  tx: Tx,
  input: { vendorId: string; userId: string; scope: DataScope; key: SealingKey; isFinal: boolean; actor: Actor },
) {
  const at = deps.now();
  const id = newId("exp_", at);
  const keyEnc = await deps.secrets.seal(tx, { vendorId: input.vendorId }, JSON.stringify(input.key), exportKeyAad(id));
  const [row] = await tx
    .insert(dataExports)
    .values({
      id,
      vendorId: input.vendorId,
      requestedBy: input.userId,
      status: "pending",
      scope: input.scope,
      keyEnc,
      createdAt: at,
    })
    .returning();
  if (!row) {
    throw new Error("the export was not stored");
  }
  await recordEvent(tx, input.actor, {
    action: "data.export_requested",
    vendorId: input.vendorId,
    at,
    data: { exportId: id, scope: input.scope, isFinal: input.isFinal },
  });
  return row;
}

export function isExportInProgress(error: unknown) {
  return isUniqueViolation(error);
}

export async function requestExport(
  deps: Deps,
  principal: Principal,
  input: { scope: DataScope; passphrase?: string | undefined; recipient?: string | undefined },
) {
  await assertOwnerProof(deps, principal);
  if ((input.passphrase === undefined) === (input.recipient === undefined)) {
    throw new AppError("invalid_request", defineMessage("send a passphrase or an age recipient, not both"));
  }
  const key = sealingKeyOf(input);
  const row = await deps.db
    .transaction((tx) =>
      createExport(deps, tx, {
        vendorId: principal.vendorId,
        userId: principal.userId,
        scope: input.scope,
        key,
        isFinal: false,
        actor: principalActor(principal),
      }),
    )
    .catch((error: unknown) => {
      throw isExportInProgress(error) ? exportInProgress() : error;
    });
  return exportView(row);
}

export async function listExports(deps: Deps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "exp_");
  const rows = await deps.db
    .select()
    .from(dataExports)
    .where(
      and(
        eq(dataExports.vendorId, principal.vendorId),
        mayActInLive(principal) ? undefined : eq(dataExports.scope, "test"),
        afterPosition(window, EXPORTS_ORDER),
      ),
    )
    .orderBy(...orderOf(EXPORTS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), exportView);
}

export async function exportDownload(deps: Deps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select({ export: dataExports, slug: vendors.slug })
    .from(dataExports)
    .innerJoin(vendors, eq(vendors.id, dataExports.vendorId))
    .where(and(eq(dataExports.vendorId, principal.vendorId), eq(dataExports.id, id)));
  const objectKey = row?.export.objectKey;
  const expiresAt = row?.export.expiresAt;
  const isExpired = expiresAt !== null && expiresAt !== undefined && expiresAt <= deps.now();
  if (row?.export.status !== "ready" || !objectKey || isExpired) {
    throw exportNotFound();
  }
  if (row.export.scope !== "test" && !mayActInLive(principal)) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("this export has live data; use a credential with live access"),
      {},
      { mode: "live" },
    );
  }
  const file = await (await dataFiles(deps)).open(objectKey);
  if (!file) {
    throw exportNotFound();
  }
  return {
    fileName: `marquekey-export-${row.slug}-${row.export.id}.tar.zst.age`,
    sizeBytes: file.sizeBytes,
    stream: file.stream,
  };
}

function modeFilter(table: PortableTable, scope: DataScope): SQL {
  if (!table.hasMode || scope === "both") {
    return sql``;
  }
  return scope === "live"
    ? sql` and (t.mode is null or t.mode = 'live')`
    : sql` and (t.mode is null or t.mode <> 'live')`;
}

function visibleJson(table: PortableTable): SQL {
  return table.hiddenColumns.reduce((json, column) => sql`${json} - ${column}::text`, sql`to_jsonb(t)`);
}

async function writeTable(
  tx: Tx,
  table: PortableTable,
  input: { vendorId: string; scope: DataScope; path: string; renewLease: () => Promise<void> },
) {
  const out = createWriteStream(input.path, { mode: 0o600 });
  for (let offset = 0; ; offset += READ_BATCH) {
    await input.renewLease();
    const rows = await tx.execute<{ line: string }>(
      sql`select (${visibleJson(table)})::text as line from ${sql.identifier(table.name)} t
        where t.vendor_id = ${input.vendorId}${modeFilter(table, input.scope)}
        order by t.ctid limit ${READ_BATCH} offset ${offset}`,
    );
    for (const row of rows) {
      out.write(`${row.line}\n`);
    }
    if (rows.length < READ_BATCH) {
      break;
    }
  }
  out.end();
  await finished(out);
  return tableEntry(input.path);
}

function attemptName(row: ExportRow) {
  return `${row.id}-${row.attempts}`;
}

async function buildExport(deps: Deps, row: ExportRow, key: SealingKey) {
  const work = workDirectory(deps, row.vendorId, attemptName(row));
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true, mode: 0o700 });
  try {
    const scoped = await withVendor(deps, row.vendorId);
    const tables = exportedTables(await portableTables());
    const manifest = await scoped.db.transaction(
      async (tx) => {
        const [vendor] = await tx.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, row.vendorId));
        const entries: ExportManifest["tables"] = {};
        for (const table of tables) {
          const path = join(work, tableFile(table.name));
          entries[table.name] = await writeTable(tx, table, {
            vendorId: row.vendorId,
            scope: row.scope,
            path,
            renewLease: () => renewLease(deps, row),
          });
        }
        return {
          formatVersion: EXPORT_FORMAT_VERSION,
          kind: "marquekey-vendor-export",
          exportId: row.id,
          vendorId: row.vendorId,
          vendorSlug: vendor?.slug ?? row.vendorId,
          scope: row.scope,
          schemaVersion: schemaVersion(),
          createdAt: deps.now().toISOString(),
          tables: entries,
        } satisfies ExportManifest;
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    const objectKey = exportKey(row.vendorId, attemptName(row));
    await renewLease(deps, row);
    const leaseMinutes = await instanceSetting(deps.db, "dataExports.leaseMinutes");
    const keepAlive = setInterval(() => {
      renewLease(deps, row).catch((error: unknown) =>
        deps.log("dataExports.leaseRenewFailed", { exportId: row.id, vendorId: row.vendorId, ...failureOf(error) }),
      );
    }, leaseMinutes * 15_000);
    const target = join(work, SEALED_FILE);
    const files = await dataFiles(deps);
    const sealed = await sealArchive({ work, manifest, key, target })
      .then(async (result) => {
        await files.put(objectKey, target);
        return result;
      })
      .finally(() => clearInterval(keepAlive));
    await renewLease(deps, row);
    const rows = Object.values(manifest.tables).reduce((total, entry) => total + entry.rows, 0);
    return { objectKey, sha256: sealed.sha256, rows };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function claimExport(deps: Deps): Promise<ExportRow | null> {
  const claimed = await deps.db.execute<{ id: string }>(
    sql`update data_exports set status = 'running', claimed_at = ${deps.now().toISOString()}, attempts = attempts + 1
      where id = (select id from data_exports where status = 'pending' order by created_at, id limit 1 for update skip locked)
      returning id`,
  );
  const id = claimed[0]?.id;
  if (!id) {
    return null;
  }
  const [row] = await deps.db.select().from(dataExports).where(eq(dataExports.id, id));
  return row ?? null;
}

function isStillClaimed(row: ExportRow) {
  return and(eq(dataExports.id, row.id), eq(dataExports.status, "running"), eq(dataExports.attempts, row.attempts));
}

class ExportLeaseLost extends Error {}

async function renewLease(deps: Deps, row: ExportRow) {
  const scoped = await withVendor(deps, row.vendorId);
  const renewed = await scoped.db
    .update(dataExports)
    .set({ claimedAt: deps.now() })
    .where(isStillClaimed(row))
    .returning({ id: dataExports.id });
  if (renewed.length === 0) {
    throw new ExportLeaseLost("the export was taken by another worker");
  }
}

async function finishExport(deps: Deps, row: ExportRow, outcome: { objectKey: string; sha256: string; rows: number }) {
  const at = deps.now();
  const days = await instanceSetting(deps.db, "cloud.exports.retentionDays");
  const scoped = await withVendor(deps, row.vendorId);
  const isStored = await scoped.db.transaction(async (tx) => {
    const updated = await tx
      .update(dataExports)
      .set({
        status: "ready",
        objectKey: outcome.objectKey,
        sha256: outcome.sha256,
        keyEnc: null,
        expiresAt: addDays(at, days),
      })
      .where(isStillClaimed(row))
      .returning({ id: dataExports.id });
    if (updated.length === 0) {
      return false;
    }
    await recordEvent(tx, SYSTEM, {
      action: "data.export_ready",
      vendorId: row.vendorId,
      at,
      data: { exportId: row.id, sha256: outcome.sha256, rows: outcome.rows },
    });
    return true;
  });
  if (!isStored) {
    await discardFile(deps, outcome.objectKey);
  }
}

async function failExport(deps: Deps, row: ExportRow, error: unknown) {
  deps.log("dataExports.failed", { exportId: row.id, vendorId: row.vendorId, ...failureOf(error) });
  const at = deps.now();
  const scoped = await withVendor(deps, row.vendorId);
  await scoped.db.transaction(async (tx) => {
    const updated = await tx
      .update(dataExports)
      .set({ status: "failed", keyEnc: null })
      .where(isStillClaimed(row))
      .returning({ id: dataExports.id });
    if (updated.length === 0) {
      return;
    }
    await recordEvent(tx, SYSTEM, {
      action: "data.export_failed",
      vendorId: row.vendorId,
      at,
      data: { exportId: row.id, reason: messageOf(error).slice(0, 200) },
    });
  });
}

export async function runExport(deps: Deps, row: ExportRow) {
  try {
    if (!row.keyEnc) {
      throw new Error("the export has no key");
    }
    const scoped = await withVendor(deps, row.vendorId);
    const key = parseStoredKey(
      await deps.secrets.open(scoped.db, { vendorId: row.vendorId }, row.keyEnc, exportKeyAad(row.id)),
    );
    await finishExport(deps, row, await buildExport(deps, row, key));
  } catch (error) {
    if (error instanceof ExportLeaseLost) {
      deps.log("dataExports.leaseLost", { exportId: row.id, vendorId: row.vendorId });
      return;
    }
    if (row.attempts >= (await instanceSetting(deps.db, "dataExports.maxAttempts"))) {
      await failExport(deps, row, error);
      return;
    }
    deps.log("dataExports.retried", { exportId: row.id, vendorId: row.vendorId, ...failureOf(error) });
    const scoped = await withVendor(deps, row.vendorId);
    await scoped.db.update(dataExports).set({ status: "pending", claimedAt: null }).where(isStillClaimed(row));
  }
}

async function expireExports(deps: Deps) {
  const now = deps.now();
  const due = await deps.db
    .select()
    .from(dataExports)
    .where(and(eq(dataExports.status, "ready"), lte(dataExports.expiresAt, now)));
  let expired = 0;
  for (const row of due) {
    try {
      if (row.objectKey) {
        await (await dataFiles(deps)).remove(row.objectKey);
      }
    } catch (error) {
      deps.log("dataExports.expireFailed", { exportId: row.id, vendorId: row.vendorId, ...failureOf(error) });
      continue;
    }
    await deps.db.update(dataExports).set({ status: "expired" }).where(eq(dataExports.id, row.id));
    expired += 1;
  }
  return expired;
}

async function recoverStaleExports(deps: Deps) {
  const now = deps.now();
  const limits = await readSettings(deps.db, ["dataExports.leaseMinutes", "dataExports.maxAttempts"]);
  const staleBefore = addMinutes(now, -limits["dataExports.leaseMinutes"]);
  const stale = await deps.db
    .select()
    .from(dataExports)
    .where(
      and(
        eq(dataExports.status, "running"),
        or(isNull(dataExports.claimedAt), lte(dataExports.claimedAt, staleBefore)),
      ),
    );
  for (const row of stale) {
    if (row.attempts >= limits["dataExports.maxAttempts"]) {
      await failExport(deps, row, new Error("the export was interrupted"));
      continue;
    }
    await deps.db.update(dataExports).set({ status: "pending", claimedAt: null }).where(isStillClaimed(row));
  }
  await sweepWorkDirectories(deps, staleBefore);
  return stale.length;
}

export async function runExportTick(deps: Deps) {
  await recoverStaleExports(deps);
  await expireImports(deps);
  const expired = await expireExports(deps);
  let built = 0;
  for (;;) {
    const row = await claimExport(deps);
    if (!row) {
      return { built, expired };
    }
    await runExport(deps, row);
    built += 1;
  }
}

export async function deleteExport(deps: Deps, principal: Principal, id: string) {
  const at = deps.now();
  const files = await dataFiles(deps);
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(dataExports)
      .where(and(eq(dataExports.vendorId, principal.vendorId), eq(dataExports.id, id)))
      .for("update");
    if (!row) {
      throw new AppError("not_found", defineMessage("this export does not exist"));
    }
    if (row.status === "running") {
      throw exportInProgress();
    }
    await tx.delete(dataExports).where(and(eq(dataExports.vendorId, principal.vendorId), eq(dataExports.id, id)));
    await recordEvent(tx, principalActor(principal), {
      action: "data.export_deleted",
      vendorId: principal.vendorId,
      at,
      data: { exportId: id, status: row.status },
    });
    if (row.objectKey) {
      await files.remove(row.objectKey);
    }
  });
}
