import { OPEN_TEST_DATA_PURGE_STATUSES, testDataPurges } from "@marquekey/db/test-data";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { failureOf } from "@marquekey/platform/failures";
import { newId } from "@marquekey/platform/ids";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { daysBefore } from "@marquekey/platform/time";
import { and, asc, eq, inArray, isNull, lt, ne } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { actorOf, type BaseDeps, type Deps, type Principal } from "../infra/context.ts";
import { AppError, isDatabaseUnavailable } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { discoverPurges } from "./test-data.purge.registry.ts";

type PurgeRow = typeof testDataPurges.$inferSelect;

export function purgeView(row: PurgeRow) {
  return {
    id: row.id,
    productId: row.productId,
    mode: row.mode,
    status: row.status,
    deleted: row.deleted,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

export async function requestPurge(
  deps: Deps,
  principal: Principal,
  input: { product?: string | undefined; confirm?: string | undefined },
) {
  await assertOwnerProof(deps, principal);
  const now = deps.now();
  const mode = isEnvironmentMode(principal.mode) ? principal.mode : "test";
  return deps.db.transaction(async (tx) => {
    const product = input.product === undefined ? null : await ownedProduct(tx, principal, input.product);
    const [vendor] = await tx.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, principal.vendorId));
    const expected = product ? product.slug : vendor?.slug;
    if (input.confirm !== expected) {
      throw new AppError("invalid_request", defineMessage("confirm: type {slug} to confirm"), { slug: expected ?? "" });
    }
    const [open] = await tx
      .select()
      .from(testDataPurges)
      .where(
        and(
          eq(testDataPurges.vendorId, principal.vendorId),
          ne(testDataPurges.status, "done"),
          eq(testDataPurges.mode, mode),
          product ? eq(testDataPurges.productId, product.id) : isNull(testDataPurges.productId),
        ),
      )
      .for("update");
    if (open && open.status !== "failed") {
      return purgeView(open);
    }
    const [saved] = open
      ? await tx
          .update(testDataPurges)
          .set({ status: "pending", error: null, requestedBy: principal.userId })
          .where(and(eq(testDataPurges.vendorId, open.vendorId), eq(testDataPurges.id, open.id)))
          .returning()
      : await tx
          .insert(testDataPurges)
          .values({
            id: newId("tdp_", now),
            vendorId: principal.vendorId,
            productId: product?.id ?? null,
            mode,
            requestedBy: principal.userId,
            createdAt: now,
          })
          .returning();
    const row = saved as PurgeRow;
    await recordEvent(tx, actorOf(principal), {
      action: "test_data.purge_requested",
      vendorId: principal.vendorId,
      at: now,
      data: { purgeId: row.id, productId: product?.id ?? null, mode },
    });
    return purgeView(row);
  });
}

export async function getPurge(deps: BaseDeps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(testDataPurges)
    .where(
      and(
        eq(testDataPurges.vendorId, principal.vendorId),
        eq(testDataPurges.mode, principal.mode),
        eq(testDataPurges.id, id),
      ),
    );
  if (!row) {
    throw new AppError("not_found", defineMessage("test data purge not found"));
  }
  return purgeView(row);
}

async function markPurgeFailed(deps: Deps, failed: PurgeRow, step: string | null, cause: unknown) {
  const failure = failureOf(cause);
  deps.log("testData.purgeFailed", { purgeId: failed.id, vendorId: failed.vendorId, step, ...failure });
  const error = [failure.errorClass, failure.code, failure.constraint].filter(Boolean).join(" ");
  await deps.db.transaction(async (tx) => {
    const marked = await tx
      .update(testDataPurges)
      .set({ status: "failed", error })
      .where(
        and(
          eq(testDataPurges.vendorId, failed.vendorId),
          eq(testDataPurges.id, failed.id),
          inArray(testDataPurges.status, OPEN_TEST_DATA_PURGE_STATUSES),
        ),
      )
      .returning({ id: testDataPurges.id });
    if (marked.length === 0) {
      return;
    }
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "test_data.purge_failed",
        vendorId: failed.vendorId,
        at: deps.now(),
        data: { purgeId: failed.id, productId: failed.productId, mode: failed.mode, step },
      },
    );
  });
}

export async function runTestDataPurges(deps: Deps) {
  const settings = await readSettings(deps.db, [
    "testData.purgeBatchSize",
    "testData.purgeBatchesPerRun",
    "testData.purgeRetentionDays",
  ]);
  const purges = await discoverPurges();
  let batches = 0;
  while (batches < settings["testData.purgeBatchesPerRun"]) {
    const attempt: { row?: PurgeRow; step?: string } = {};
    const progressed = await deps.db
      .transaction(async (tx) => {
        const [open] = await tx
          .select()
          .from(testDataPurges)
          .where(inArray(testDataPurges.status, OPEN_TEST_DATA_PURGE_STATUSES))
          .orderBy(asc(testDataPurges.createdAt))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!open) {
          return false;
        }
        attempt.row = open;
        const now = deps.now();
        const known = purges.findIndex((purge) => purge.name === open.step);
        const deleted = { ...open.deleted };
        const carry = { ...open.carry };
        const memory = {
          remember: (name: string, ids: string[]) => {
            carry[name] = [...new Set([...(carry[name] ?? []), ...ids])];
          },
          recall: (name: string) => carry[name] ?? [],
        };
        let position = known === -1 ? 0 : known;
        let removed = 0;
        while (position < purges.length && removed === 0) {
          const current = purges[position] as (typeof purges)[number];
          attempt.step = current.name;
          removed = await current.run(
            tx,
            { vendorId: open.vendorId, productId: open.productId, mode: open.mode, at: now },
            settings["testData.purgeBatchSize"],
            memory,
            deps,
          );
          deleted[current.name] = (deleted[current.name] ?? 0) + removed;
          position += removed === 0 ? 1 : 0;
        }
        const finished = position >= purges.length;
        const step = purges[Math.min(position, purges.length - 1)]?.name ?? null;
        await tx
          .update(testDataPurges)
          .set({ step, deleted, carry, status: finished ? "done" : "running", finishedAt: finished ? now : null })
          .where(and(eq(testDataPurges.vendorId, open.vendorId), eq(testDataPurges.id, open.id)));
        if (finished) {
          await recordEvent(
            tx,
            { type: "system" },
            {
              action: "test_data.deleted",
              vendorId: open.vendorId,
              at: now,
              data: { purgeId: open.id, productId: open.productId, mode: open.mode, deleted },
            },
          );
        }
        return true;
      })
      .catch(async (cause: unknown) => {
        if (!attempt.row || isDatabaseUnavailable(cause)) {
          throw cause;
        }
        await markPurgeFailed(deps, attempt.row, attempt.step ?? attempt.row.step, cause);
        return true;
      });
    if (!progressed) {
      break;
    }
    batches += 1;
  }
  await deps.db
    .delete(testDataPurges)
    .where(
      and(
        eq(testDataPurges.status, "done"),
        lt(testDataPurges.finishedAt, daysBefore(deps.now(), settings["testData.purgeRetentionDays"])),
      ),
    );
  return { batches };
}
