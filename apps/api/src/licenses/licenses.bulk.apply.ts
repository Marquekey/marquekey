import type { Mode } from "@marquekey/contracts/primitives";
import { type LicenseBulkFailure, licenseBulkOperations } from "@marquekey/db/licenses";
import { asc, eq, inArray } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { inBatches } from "../infra/batches.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { readSettings } from "../infra/settings.ts";
import { applyToLicense } from "./licenses.bulk.actions.ts";
import type { BulkActionInput } from "./licenses.bulk.schemas.ts";
import { actorOf, type BulkRow, failureOf } from "./licenses.bulk.service.ts";

export async function applyPendingBulks(deps: Deps): Promise<number> {
  const size = (await readSettings(deps.db, ["licenses.jobBatchSize"]))["licenses.jobBatchSize"];
  let licensesHandled = 0;
  await inBatches(size, async () => {
    const claimed = await deps.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(licenseBulkOperations)
        .where(inArray(licenseBulkOperations.status, ["pending", "running"]))
        .orderBy(asc(licenseBulkOperations.createdAt), asc(licenseBulkOperations.id))
        .limit(1)
        .for("update", { skipLocked: true });
      return row ? runBatch(deps, tx, row, size) : null;
    });
    licensesHandled += claimed ?? 0;
    return claimed === null ? 0 : size;
  });
  return licensesHandled;
}

async function runBatch(deps: Deps, tx: Tx, row: BulkRow, size: number) {
  const now = deps.now();
  const actor = actorOf(row);
  const scope = {
    vendorId: row.vendorId,
    mode: row.mode as Mode,
    resellerId: row.resellerId,
    apiKey: null,
    productIds: null,
  };
  const action = row.action as BulkActionInput;
  const slice = row.licenseIds.slice(row.processed, row.processed + size);
  let changed = row.changed;
  let unchanged = row.unchanged;
  const failures: LicenseBulkFailure[] = [...row.failures];
  for (const id of slice) {
    try {
      const outcome = await tx.transaction((step) => applyToLicense(deps, step, scope, actor, id, action, now, row.id));
      changed += outcome === "changed" ? 1 : 0;
      unchanged += outcome === "unchanged" ? 1 : 0;
    } catch (error) {
      failures.push(failureOf(id, error));
    }
  }
  const processed = row.processed + slice.length;
  const isDone = processed >= row.licenseIds.length;
  await tx
    .update(licenseBulkOperations)
    .set({
      status: isDone ? "completed" : "running",
      processed,
      changed,
      unchanged,
      failures,
      startedAt: row.startedAt ?? now,
      completedAt: isDone ? now : null,
      updatedAt: now,
    })
    .where(eq(licenseBulkOperations.id, row.id));
  if (isDone) {
    await recordEvent(tx, actor, {
      action: "license.bulk_applied",
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      resellerId: row.resellerId,
      at: now,
      data: {
        bulkId: row.id,
        action: action.type,
        total: row.licenseIds.length,
        changed,
        unchanged,
        failed: failures.length,
      },
    });
  }
  return slice.length;
}
