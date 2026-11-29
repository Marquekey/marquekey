import type { Db, Tx } from "@marquekey/db";
import { type LicenseBulkFailure, licenseBulkOperations } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addSeconds } from "@marquekey/platform/time";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { principalActor } from "../audit/audit.service.ts";
import type { Actor, Deps, Principal } from "../infra/context.ts";
import { AppError, messageOf } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readSettings } from "../infra/settings.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import { applyToLicense, isTransition } from "./licenses.bulk.actions.ts";
import type { BulkActionInput, BulkSelectionInput } from "./licenses.bulk.schemas.ts";
import { resolveSelection, selectionDigest } from "./licenses.bulk.selection.ts";
import type { LicenseScope } from "./licenses.view.ts";

export const BULK_CHANNEL = "licenses_bulk";

export type BulkRow = typeof licenseBulkOperations.$inferSelect;

const PREVIEW_NOT_FOUND = defineMessage("the preview does not exist, expired or was already applied");
const OPERATION_NOT_FOUND = defineMessage("bulk operation not found");

class Discard extends Error {}

export function failureOf(licenseId: string, error: unknown): LicenseBulkFailure {
  return {
    licenseId,
    code: error instanceof AppError ? error.code : "internal_error",
    message: messageOf(error),
  };
}

export function actorOf(row: Pick<BulkRow, "actorType" | "actorId">): Actor {
  return { type: row.actorType, id: row.actorId };
}

function assertMayRun(principal: Principal, action: BulkActionInput) {
  if (isTransition(action) && principal.apiKey && !principal.apiKey.scopes.has("licenses:operate")) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

function visibleBulks(principal: LicenseScope) {
  const ids = principal.productIds;
  return and(
    eq(licenseBulkOperations.vendorId, principal.vendorId),
    eq(licenseBulkOperations.mode, principal.mode),
    resellerMatches(licenseBulkOperations.resellerId, principal),
    ids ? inArray(licenseBulkOperations.productId, [...ids]) : undefined,
  );
}

async function ownedBulk(db: Db | Tx, principal: LicenseScope, id: string, lock?: "update"): Promise<BulkRow> {
  const query = db
    .select()
    .from(licenseBulkOperations)
    .where(and(visibleBulks(principal), eq(licenseBulkOperations.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", OPERATION_NOT_FOUND);
  }
  return row;
}

function bulkView(row: BulkRow) {
  return {
    id: row.id,
    productId: row.productId,
    status: row.status,
    selection: row.selection,
    action: row.action,
    total: row.licenseIds.length,
    processed: row.processed,
    changed: row.changed,
    unchanged: row.unchanged,
    failed: row.failures.length,
    failures: row.failures,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

async function dryRun(
  deps: Deps,
  scope: LicenseScope,
  actor: Actor,
  ids: readonly string[],
  action: BulkActionInput,
  bulkId: string,
) {
  const now = deps.now();
  let willChange = 0;
  let unchanged = 0;
  const failures: LicenseBulkFailure[] = [];
  await deps.db
    .transaction(async (tx) => {
      for (const id of ids) {
        try {
          const outcome = await tx.transaction((step) =>
            applyToLicense(deps, step, scope, actor, id, action, now, bulkId),
          );
          willChange += outcome === "changed" ? 1 : 0;
          unchanged += outcome === "unchanged" ? 1 : 0;
        } catch (error) {
          failures.push(failureOf(id, error));
        }
      }
      throw new Discard();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Discard)) {
        throw error;
      }
    });
  return { willChange, unchanged, failures };
}

export async function previewBulk(
  deps: Deps,
  principal: Principal,
  input: { selection: BulkSelectionInput; action: BulkActionInput },
) {
  const now = deps.now();
  assertMayRun(principal, input.action);
  const product = await ownedProduct(deps.db, principal, input.selection.productId);
  if (!isTransition(input.action)) {
    await assertProductAccepts(deps.db, { vendorId: product.vendorId, productId: product.id, mode: principal.mode });
  }
  const limits = await readSettings(deps.db, ["licenses.bulkMaxLicenses", "licenses.bulkPreviewSeconds"]);
  const { selected, missing } = await resolveSelection(
    deps.db,
    principal,
    input.selection,
    limits["licenses.bulkMaxLicenses"],
  );
  const id = newId("bulk_", now);
  const actor = principalActor(principal);
  const ids = selected.map((license) => license.id);
  const result = await dryRun(deps, principal, actor, ids, input.action, id);
  const expiresAt = addSeconds(now, limits["licenses.bulkPreviewSeconds"]);
  const preview = {
    expiresAt: expiresAt.toISOString(),
    total: ids.length,
    missing,
    willChange: result.willChange,
    unchanged: result.unchanged,
    failures: result.failures,
  };
  await deps.db
    .delete(licenseBulkOperations)
    .where(
      and(
        eq(licenseBulkOperations.vendorId, principal.vendorId),
        eq(licenseBulkOperations.status, "previewed"),
        lt(licenseBulkOperations.expiresAt, now),
      ),
    );
  await deps.db.insert(licenseBulkOperations).values({
    id,
    vendorId: principal.vendorId,
    productId: product.id,
    mode: principal.mode,
    resellerId: principal.resellerId,
    status: "previewed",
    actorType: principal.apiKey ? "api_key" : "user",
    actorId: principal.apiKey ? principal.apiKey.id : principal.userId,
    selection: input.selection,
    action: input.action,
    selectionDigest: selectionDigest(selected),
    licenseIds: ids,
    preview,
    expiresAt,
    createdAt: now,
    updatedAt: now,
  });
  return { previewToken: id, ...preview };
}

export async function applyBulk(deps: Deps, principal: Principal, previewToken: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const row = await ownedBulk(tx, principal, previewToken, "update").catch((error: unknown) => {
      throw error instanceof AppError ? new AppError("not_found", PREVIEW_NOT_FOUND) : error;
    });
    if (row.status !== "previewed" || row.expiresAt <= now) {
      throw new AppError("not_found", PREVIEW_NOT_FOUND);
    }
    const selection = row.selection as BulkSelectionInput;
    const action = row.action as BulkActionInput;
    assertMayRun(principal, action);
    if (!isTransition(action)) {
      await assertProductAccepts(tx, row);
    }
    const cap = (await readSettings(tx, ["licenses.bulkMaxLicenses"]))["licenses.bulkMaxLicenses"];
    const { selected } = await resolveSelection(tx, principal, selection, cap);
    if (selectionDigest(selected) !== row.selectionDigest) {
      throw new AppError(
        "bulk_selection_changed",
        defineMessage("the licenses of the selection changed since the preview"),
      );
    }
    if (selected.length === 0) {
      throw new AppError("invalid_request", defineMessage("selection: no license matches"));
    }
    const [updated] = await tx
      .update(licenseBulkOperations)
      .set({ status: "pending", updatedAt: now })
      .where(eq(licenseBulkOperations.id, row.id))
      .returning();
    await tx.execute(sql`select pg_notify(${BULK_CHANNEL}, '')`);
    return bulkView(updated as BulkRow);
  });
}

export async function getBulk(deps: Deps, principal: Principal, id: string) {
  return bulkView(await ownedBulk(deps.db, principal, id));
}
