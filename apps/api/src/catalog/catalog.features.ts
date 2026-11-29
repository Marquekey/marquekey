import type { Db, Tx } from "@marquekey/db";
import { productFeatures } from "@marquekey/db/catalog";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, isNull } from "drizzle-orm";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { assertDocumentsFit } from "../infra/document-fit.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { assertCatalogKey } from "./catalog.keys.ts";
import {
  assertCatalogEditable,
  assertNotInUse,
  cleanLabels,
  exists,
  FEATURE_NOT_FOUND,
  type FeatureRow,
  featureView,
  type Labels,
  limitReached,
  recordCatalogChange,
} from "./catalog.service.ts";

const FEATURES_ORDER: Keyset = { sort: productFeatures.key, id: productFeatures.id, direction: "asc" };

export async function listFeatures(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  request: PageRequest & { archived?: "include" | undefined },
) {
  await ownedProduct(deps.db, principal, productId);
  const window = await pageWindow(deps.db, request, "feat_");
  const rows = await deps.db
    .select()
    .from(productFeatures)
    .where(
      and(
        eq(productFeatures.vendorId, principal.vendorId),
        eq(productFeatures.productId, productId),
        request.archived === "include" ? undefined : isNull(productFeatures.archivedAt),
        afterPosition(window, FEATURES_ORDER),
      ),
    )
    .orderBy(...orderOf(FEATURES_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.key, id: row.id }), featureView);
}

export async function createFeature(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  input: { code: string; labels?: Labels | undefined; sellable?: boolean | undefined },
) {
  assertCatalogKey(input.code);
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      await ownedProduct(tx, principal, productId, "update");
      await assertLanguageCount(tx, { labels: input.labels });
      await assertCatalogEditable(tx, principal.vendorId, productId);
      const limit = (await readSettings(tx, ["catalog.maxFeatures"]))["catalog.maxFeatures"];
      const [counted] = await tx
        .select({ total: count() })
        .from(productFeatures)
        .where(and(eq(productFeatures.vendorId, principal.vendorId), eq(productFeatures.productId, productId)));
      if ((counted?.total ?? 0) >= limit) {
        throw limitReached("features", limit);
      }
      const [row] = await tx
        .insert(productFeatures)
        .values({
          id: newId("feat_", now),
          vendorId: principal.vendorId,
          productId,
          key: input.code,
          labels: cleanLabels(input.labels),
          sellable: input.sellable ?? true,
        })
        .returning();
      if (row?.sellable) {
        await assertDocumentsFit(tx, { vendorId: principal.vendorId, productId });
      }
      await recordCatalogChange(tx, principal, productId, now, {
        entity: "feature",
        key: input.code,
        change: "created",
      });
      return featureView(row as FeatureRow);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists(input.code) : error;
    });
}

async function featureById(db: Db | Tx, principal: Principal, id: string) {
  const [row] = await db
    .select()
    .from(productFeatures)
    .where(and(eq(productFeatures.vendorId, principal.vendorId), eq(productFeatures.id, id)));
  const allowed = principal.productIds;
  if (!row || (allowed && !allowed.includes(row.productId))) {
    throw new AppError("not_found", FEATURE_NOT_FOUND);
  }
  return row;
}

export async function updateFeature(
  deps: BaseDeps,
  principal: Principal,
  id: string,
  input: { labels?: Labels | undefined; sellable?: boolean | undefined },
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const first = await featureById(tx, principal, id);
    await assertCatalogEditable(tx, principal.vendorId, first.productId);
    if (input.sellable === true && !first.sellable) {
      await ownedProduct(tx, principal, first.productId, "update");
    }
    const current = await featureById(tx, principal, id);
    const changes: Partial<typeof productFeatures.$inferInsert> = {};
    if (input.labels !== undefined) {
      await assertLanguageCount(tx, { labels: input.labels });
      changes.labels = cleanLabels(input.labels);
    }
    if (input.sellable !== undefined) {
      changes.sellable = input.sellable;
    }
    if (Object.keys(changes).length === 0) {
      return featureView(current);
    }
    const [row] = await tx
      .update(productFeatures)
      .set(changes)
      .where(and(eq(productFeatures.vendorId, principal.vendorId), eq(productFeatures.id, id)))
      .returning();
    if (row?.sellable && !current.sellable && row.archivedAt === null) {
      await assertDocumentsFit(tx, { vendorId: principal.vendorId, productId: current.productId });
    }
    await recordCatalogChange(tx, principal, current.productId, now, {
      entity: "feature",
      key: current.key,
      change: "updated",
    });
    return featureView(row as FeatureRow);
  });
}

export async function setFeatureArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const first = await featureById(tx, principal, id);
    await assertCatalogEditable(tx, principal.vendorId, first.productId);
    await ownedProduct(tx, principal, first.productId, "update");
    const current = await featureById(tx, principal, id);
    if ((current.archivedAt !== null) === archived) {
      return featureView(current);
    }
    if (archived) {
      await assertNotInUse(tx, { vendorId: principal.vendorId, productId: current.productId }, "feature", current.key);
    }
    const [row] = await tx
      .update(productFeatures)
      .set({ archivedAt: archived ? now : null })
      .where(and(eq(productFeatures.vendorId, principal.vendorId), eq(productFeatures.id, id)))
      .returning();
    if (!archived && row?.sellable) {
      await assertDocumentsFit(tx, { vendorId: principal.vendorId, productId: current.productId });
    }
    await recordCatalogChange(tx, principal, current.productId, now, {
      entity: "feature",
      key: current.key,
      change: archived ? "archived" : "unarchived",
    });
    return featureView(row as FeatureRow);
  });
}

export async function assertFeatureExists(tx: Tx, vendorId: string, productId: string, featureKey: string) {
  const [feature] = await tx
    .select({ archivedAt: productFeatures.archivedAt })
    .from(productFeatures)
    .where(
      and(
        eq(productFeatures.vendorId, vendorId),
        eq(productFeatures.productId, productId),
        eq(productFeatures.key, featureKey),
      ),
    );
  if (!feature || feature.archivedAt !== null) {
    throw new AppError(
      "invalid_feature_key",
      defineMessage("featureCode: {key} is not a feature of this product"),
      { key: featureKey },
      { setting: "featureCode", key: featureKey },
    );
  }
}

export async function sellableFeatureKeys(tx: Tx, vendorId: string, productId: string): Promise<string[]> {
  const rows = await tx
    .select({ key: productFeatures.key })
    .from(productFeatures)
    .where(
      and(
        eq(productFeatures.vendorId, vendorId),
        eq(productFeatures.productId, productId),
        eq(productFeatures.sellable, true),
        isNull(productFeatures.archivedAt),
      ),
    );
  return rows.map((row) => row.key);
}
