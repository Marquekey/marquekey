import type { Db, Tx } from "@marquekey/db";
import { productLimits } from "@marquekey/db/catalog";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, isNull } from "drizzle-orm";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { assertFeatureExists } from "./catalog.features.ts";
import { assertCatalogKey } from "./catalog.keys.ts";
import {
  assertCatalogEditable,
  assertNotInUse,
  cleanLabels,
  exists,
  type Labels,
  LIMIT_NOT_FOUND,
  type LimitRow,
  limitReached,
  limitView,
  recordCatalogChange,
} from "./catalog.service.ts";

const LIMITS_ORDER: Keyset = { sort: productLimits.key, id: productLimits.id, direction: "asc" };

export function assertLimitShape(key: string, featureKey: string | null | undefined) {
  assertCatalogKey(key);
  if (key.includes(".") && !featureKey) {
    throw new AppError(
      "invalid_feature_key",
      defineMessage("{key}: an id with a dot needs the feature it belongs to"),
      { key },
      { key },
    );
  }
}

export async function listLimits(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  request: PageRequest & { archived?: "include" | undefined },
) {
  await ownedProduct(deps.db, principal, productId);
  const window = await pageWindow(deps.db, request, "lim_");
  const rows = await deps.db
    .select()
    .from(productLimits)
    .where(
      and(
        eq(productLimits.vendorId, principal.vendorId),
        eq(productLimits.productId, productId),
        request.archived === "include" ? undefined : isNull(productLimits.archivedAt),
        afterPosition(window, LIMITS_ORDER),
      ),
    )
    .orderBy(...orderOf(LIMITS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.key, id: row.id }), limitView);
}

export async function createLimit(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  input: {
    code: string;
    featureCode?: string | null | undefined;
    unit?: string | null | undefined;
    labels?: Labels | undefined;
  },
) {
  assertLimitShape(input.code, input.featureCode);
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      await ownedProduct(tx, principal, productId, "update");
      await assertLanguageCount(tx, { labels: input.labels });
      await assertCatalogEditable(tx, principal.vendorId, productId);
      const limit = (await readSettings(tx, ["catalog.maxLimits"]))["catalog.maxLimits"];
      const [counted] = await tx
        .select({ total: count() })
        .from(productLimits)
        .where(and(eq(productLimits.vendorId, principal.vendorId), eq(productLimits.productId, productId)));
      if ((counted?.total ?? 0) >= limit) {
        throw limitReached("limits", limit);
      }
      if (input.featureCode) {
        await assertFeatureExists(tx, principal.vendorId, productId, input.featureCode);
      }
      const [row] = await tx
        .insert(productLimits)
        .values({
          id: newId("lim_", now),
          vendorId: principal.vendorId,
          productId,
          key: input.code,
          featureKey: input.featureCode ?? null,
          unit: input.unit ?? null,
          labels: cleanLabels(input.labels),
        })
        .returning();
      await recordCatalogChange(tx, principal, productId, now, { entity: "limit", key: input.code, change: "created" });
      return limitView(row as LimitRow);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists(input.code) : error;
    });
}

async function limitById(db: Db | Tx, principal: Principal, id: string) {
  const [row] = await db
    .select()
    .from(productLimits)
    .where(and(eq(productLimits.vendorId, principal.vendorId), eq(productLimits.id, id)));
  const allowed = principal.productIds;
  if (!row || (allowed && !allowed.includes(row.productId))) {
    throw new AppError("not_found", LIMIT_NOT_FOUND);
  }
  return row;
}

export async function updateLimit(
  deps: BaseDeps,
  principal: Principal,
  id: string,
  input: { unit?: string | null | undefined; labels?: Labels | undefined },
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const current = await limitById(tx, principal, id);
    await assertCatalogEditable(tx, principal.vendorId, current.productId);
    const changes: Partial<typeof productLimits.$inferInsert> = {};
    if (input.labels !== undefined) {
      await assertLanguageCount(tx, { labels: input.labels });
      changes.labels = cleanLabels(input.labels);
    }
    if (input.unit !== undefined) {
      changes.unit = input.unit;
    }
    if (Object.keys(changes).length === 0) {
      return limitView(current);
    }
    const [row] = await tx
      .update(productLimits)
      .set(changes)
      .where(and(eq(productLimits.vendorId, principal.vendorId), eq(productLimits.id, id)))
      .returning();
    await recordCatalogChange(tx, principal, current.productId, now, {
      entity: "limit",
      key: current.key,
      change: "updated",
    });
    return limitView(row as LimitRow);
  });
}

export async function setLimitArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const first = await limitById(tx, principal, id);
    await assertCatalogEditable(tx, principal.vendorId, first.productId);
    await ownedProduct(tx, principal, first.productId, "update");
    const current = await limitById(tx, principal, id);
    if ((current.archivedAt !== null) === archived) {
      return limitView(current);
    }
    if (archived) {
      await assertNotInUse(tx, { vendorId: principal.vendorId, productId: current.productId }, "limit", current.key);
    }
    const [row] = await tx
      .update(productLimits)
      .set({ archivedAt: archived ? now : null })
      .where(and(eq(productLimits.vendorId, principal.vendorId), eq(productLimits.id, id)))
      .returning();
    await recordCatalogChange(tx, principal, current.productId, now, {
      entity: "limit",
      key: current.key,
      change: archived ? "archived" : "unarchived",
    });
    return limitView(row as LimitRow);
  });
}
