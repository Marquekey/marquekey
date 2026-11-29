import type { Db, Tx } from "@marquekey/db";
import { plans } from "@marquekey/db/plans";
import { planStoreTerms, prices, storePlans, supportLevels } from "@marquekey/db/store-pricing";
import type { Interval } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError, isForeignKeyViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { ownedPlan } from "../plans/plans.service.ts";
import { assertWithinCeilings } from "../plans/plans.terms.ts";
import { assertStoreQuotable } from "../prices/prices.quotable.ts";
import {
  enabledIntervals,
  type StoreConfig,
  type StoreScope,
  storeConfig,
  writableProduct,
} from "../prices/prices.scope.ts";

export type StorePlanRow = typeof storePlans.$inferSelect;

export const HIDDEN_REASONS = ["draft", "plan_archived", "model_off", "not_priced"] as const;
export type HiddenReason = (typeof HIDDEN_REASONS)[number];

const STORE_PLANS_ORDER: Keyset = { sort: storePlans.createdAt, id: storePlans.id, direction: "asc" };

export interface LivePrices {
  plan: Map<string, { monthlyAmount: number; onceAmount: number | null }>;
  feature: Map<string, number>;
}

export async function livePrices(db: Db | Tx, scope: StoreScope): Promise<LivePrices> {
  const rows = await db
    .select()
    .from(prices)
    .where(
      and(
        eq(prices.vendorId, scope.vendorId),
        eq(prices.productId, scope.productId),
        eq(prices.mode, scope.mode),
        isNull(prices.archivedAt),
      ),
    );
  return {
    plan: new Map(
      rows
        .filter((row) => row.planId !== null)
        .map((row) => [row.planId as string, { monthlyAmount: row.monthlyAmount, onceAmount: row.onceAmount }]),
    ),
    feature: new Map(rows.flatMap((row) => (row.featureKey === null ? [] : [[row.featureKey, row.monthlyAmount]]))),
  };
}

export function hiddenReasonOf(
  row: Pick<StorePlanRow, "isPublished" | "planId" | "features" | "defaultInterval">,
  planArchived: boolean,
  config: Pick<StoreConfig, "pricingModels">,
  live: LivePrices,
): HiddenReason | null {
  if (!row.isPublished) {
    return "draft";
  }
  if (planArchived) {
    return "plan_archived";
  }
  if (row.features !== null) {
    if (!config.pricingModels.includes("calculator")) {
      return "model_off";
    }
    return row.features.every((feature) => live.feature.has(feature)) ? null : "not_priced";
  }
  if (!config.pricingModels.includes("plans")) {
    return "model_off";
  }
  const price = live.plan.get(row.planId);
  const priced = price !== undefined && (row.defaultInterval !== null || price.onceAmount !== null);
  return priced ? null : "not_priced";
}

function storePlanView(row: StorePlanRow, hiddenReason: HiddenReason | null) {
  return {
    id: row.id,
    productId: row.productId,
    planId: row.planId,
    nameLabels: row.nameLabels,
    descriptionLabels: row.descriptionLabels,
    features: row.features,
    defaultInterval: row.defaultInterval,
    defaultInstances: row.defaultInstances,
    isPublished: row.isPublished,
    sortOrder: row.sortOrder,
    contactSalesOnly: row.contactSalesOnly,
    isShownInStore: hiddenReason === null,
    hiddenReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function viewsOf(db: Db | Tx, scope: StoreScope, rows: StorePlanRow[]) {
  if (rows.length === 0) {
    return [];
  }
  const config = await storeConfig(db, scope);
  const live = await livePrices(db, scope);
  const planRows = await db
    .select({ id: plans.id, archivedAt: plans.archivedAt })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        inArray(plans.id, [...new Set(rows.map((row) => row.planId))]),
      ),
    );
  const archived = new Map(planRows.map((row) => [row.id, row.archivedAt !== null]));
  return rows.map((row) => storePlanView(row, hiddenReasonOf(row, archived.get(row.planId) ?? false, config, live)));
}

function visible(
  principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "resellerId" | "productIds">,
): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(storePlans.vendorId, principal.vendorId),
    eq(storePlans.mode, principal.mode),
    sql`${storePlans.planId} in (select ${plans.id} from ${plans} where ${plans.vendorId} = ${principal.vendorId} and ${resellerMatches(plans.resellerId, principal)})`,
    ids ? inArray(storePlans.productId, [...ids]) : undefined,
  );
}

async function ownedStorePlan(db: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(storePlans)
    .where(and(visible(principal), eq(storePlans.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("store plan not found"));
  }
  return row;
}

export async function listStorePlans(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "spl_");
  const rows = await deps.db
    .select()
    .from(storePlans)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(storePlans.productId, request.productId),
        afterPosition(window, STORE_PLANS_ORDER),
      ),
    )
    .orderBy(...orderOf(STORE_PLANS_ORDER))
    .limit(window.limit + 1);
  const shown = rows.slice(0, window.limit);
  const byProduct = new Map<string, StorePlanRow[]>();
  for (const row of shown) {
    byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row]);
  }
  const views = new Map<string, ReturnType<typeof storePlanView>>();
  for (const [productId, group] of byProduct) {
    for (const view of await viewsOf(
      deps.db,
      { vendorId: principal.vendorId, productId, mode: principal.mode },
      group,
    )) {
      views.set(view.id, view);
    }
  }
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => views.get(row.id) as ReturnType<typeof storePlanView>,
  );
}

export async function getStorePlan(deps: BaseDeps, principal: Principal, id: string) {
  const row = await ownedStorePlan(deps.db, principal, id);
  const [view] = await viewsOf(deps.db, { vendorId: row.vendorId, productId: row.productId, mode: row.mode }, [row]);
  return view as ReturnType<typeof storePlanView>;
}

async function assertStorablePlan(tx: Tx, principal: Principal, scope: StoreScope, planId: string) {
  const plan = await ownedPlan(tx, principal, planId, "share");
  if (plan.productId !== scope.productId) {
    throw new AppError("not_found", defineMessage("plan not found"));
  }
  if (plan.isSystem || !plan.sellable) {
    throw new AppError("not_sold_in_store", defineMessage("the plan {planId} is not sold in the store"), {
      planId: plan.id,
    });
  }
  return plan;
}

export async function instancesCeiling(tx: Db | Tx, vendorId: string, config: Pick<StoreConfig, "instancesMax">) {
  const max = (await readVendorSettings(tx, vendorId, ["store.maxSubscriptionInstances"]))[
    "store.maxSubscriptionInstances"
  ];
  return Math.min(max, config.instancesMax ?? max);
}

async function assertInstances(tx: Tx, scope: StoreScope, config: StoreConfig, instances: number) {
  const max = await instancesCeiling(tx, scope.vendorId, config);
  if (instances < 1 || instances > max) {
    throw new AppError(
      "invalid_quantity",
      defineMessage("instances: choose between 1 and {max}"),
      { max },
      { setting: "instances", max },
    );
  }
  await assertWithinCeilings(tx, scope, { features: [], limits: {}, maxActivations: instances });
}

export interface StorePlanFields {
  planId: string;
  nameLabels: Record<string, string>;
  descriptionLabels: Record<string, string>;
  features: string[] | null;
  defaultInterval: Interval | null;
  defaultInstances: number;
  isPublished: boolean;
  sortOrder: number;
  contactSalesOnly: boolean;
}

async function checkStorePlan(
  tx: Tx,
  principal: Principal,
  scope: StoreScope,
  config: StoreConfig,
  fields: StorePlanFields,
) {
  const plan = await assertStorablePlan(tx, principal, scope, fields.planId);
  if (fields.isPublished && plan.archivedAt !== null) {
    throw new AppError("plan_archived", defineMessage("the plan is archived"));
  }
  if (fields.defaultInterval !== null && !enabledIntervals(config).includes(fields.defaultInterval)) {
    throw new AppError("interval_unavailable", defineMessage("this billing period is not offered"));
  }
  await assertInstances(tx, scope, config, fields.defaultInstances);
  if (fields.features === null) {
    return;
  }
  if (fields.features.length === 0 || new Set(fields.features).size !== fields.features.length) {
    throw new AppError(
      "invalid_request",
      defineMessage("features: list each feature once, or send null"),
      {},
      { setting: "features" },
    );
  }
  if (fields.defaultInterval === null) {
    throw new AppError(
      "invalid_request",
      defineMessage("features: a calculator preset is a subscription"),
      {},
      { setting: "features" },
    );
  }
  if (principal.resellerId !== null) {
    throw new AppError(
      "invalid_request",
      defineMessage("features: a reseller sells its own plans, not presets"),
      {},
      { setting: "features" },
    );
  }
  const catalog = await activeCatalog(tx, scope);
  const notSold = fields.features.find((key) => !catalog.features.get(key)?.sellable);
  if (notSold !== undefined) {
    throw new AppError("not_sold_in_store", defineMessage("feature {featureKey} is not sold in the store"), {
      featureKey: notSold,
    });
  }
  await assertWithinCeilings(tx, scope, { features: fields.features, limits: {}, maxActivations: 1 });
}

export type StorePlanInput = Partial<StorePlanFields> & Pick<StorePlanFields, "planId" | "nameLabels">;

export async function createStorePlan(deps: BaseDeps, principal: Principal, productId: string, input: StorePlanInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const scope = await writableProduct(tx, principal, productId);
    await assertLanguageCount(tx, { nameLabels: input.nameLabels, descriptionLabels: input.descriptionLabels });
    const config = await storeConfig(tx, scope, "share");
    const fields: StorePlanFields = {
      planId: input.planId,
      nameLabels: input.nameLabels,
      descriptionLabels: input.descriptionLabels ?? {},
      features: input.features ?? null,
      defaultInterval:
        input.defaultInterval === undefined ? (enabledIntervals(config)[0] ?? null) : input.defaultInterval,
      defaultInstances: input.defaultInstances ?? 1,
      isPublished: input.isPublished ?? false,
      sortOrder: input.sortOrder ?? 0,
      contactSalesOnly: input.contactSalesOnly ?? false,
    };
    const max = (await readVendorSettings(tx, principal.vendorId, ["store.maxStorePlansPerProduct"]))[
      "store.maxStorePlansPerProduct"
    ];
    const [counted] = await tx
      .select({ total: count() })
      .from(storePlans)
      .where(
        and(
          eq(storePlans.vendorId, scope.vendorId),
          eq(storePlans.productId, scope.productId),
          eq(storePlans.mode, scope.mode),
        ),
      );
    if ((counted?.total ?? 0) >= max) {
      throw new AppError(
        "invalid_request",
        defineMessage("this product already has {limit} store plans in this mode"),
        { limit: max },
        { limit: max },
      );
    }
    await checkStorePlan(tx, principal, scope, config, fields);
    const [row] = await tx
      .insert(storePlans)
      .values({ id: newId("spl_", now), ...scope, ...fields, createdAt: now, updatedAt: now })
      .returning();
    const created = row as StorePlanRow;
    await recordForPrincipal(tx, principal, {
      action: "store_plan.created",
      ...scope,
      at: now,
      data: { storePlanId: created.id, planId: created.planId },
    });
    return (await viewsOf(tx, scope, [created]))[0] as ReturnType<typeof storePlanView>;
  });
}

export type StorePlanPatch = Partial<Omit<StorePlanFields, "planId">>;

export async function updateStorePlan(deps: BaseDeps, principal: Principal, id: string, patch: StorePlanPatch) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedStorePlan(tx, principal, id, "update");
    await assertLanguageCount(tx, { nameLabels: patch.nameLabels, descriptionLabels: patch.descriptionLabels });
    const scope = {
      vendorId: before.vendorId,
      productId: before.productId,
      mode: before.mode,
      resellerId: principal.resellerId,
    };
    const config = await storeConfig(tx, scope, "share");
    const fields: StorePlanFields = {
      planId: before.planId,
      nameLabels: patch.nameLabels ?? before.nameLabels,
      descriptionLabels: patch.descriptionLabels ?? before.descriptionLabels,
      features: patch.features === undefined ? before.features : patch.features,
      defaultInterval: patch.defaultInterval === undefined ? before.defaultInterval : patch.defaultInterval,
      defaultInstances: patch.defaultInstances ?? before.defaultInstances,
      isPublished: patch.isPublished ?? before.isPublished,
      sortOrder: patch.sortOrder ?? before.sortOrder,
      contactSalesOnly: patch.contactSalesOnly ?? before.contactSalesOnly,
    };
    const changed = Object.entries(fields)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof StorePlanRow]))
      .map(([key]) => key);
    if (changed.length === 0) {
      return (await viewsOf(tx, scope, [before]))[0] as ReturnType<typeof storePlanView>;
    }
    await checkStorePlan(tx, principal, scope, config, fields);
    const [row] = await tx
      .update(storePlans)
      .set({ ...fields, updatedAt: now })
      .where(eq(storePlans.id, id))
      .returning();
    await assertStoreQuotable(tx, scope);
    await recordForPrincipal(tx, principal, {
      action: "store_plan.updated",
      ...scope,
      at: now,
      data: { storePlanId: id, changed },
    });
    return (await viewsOf(tx, scope, [row as StorePlanRow]))[0] as ReturnType<typeof storePlanView>;
  });
}

export async function deleteStorePlan(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db
    .transaction(async (tx) => {
      const before = await ownedStorePlan(tx, principal, id, "update");
      await tx.delete(storePlans).where(eq(storePlans.id, id));
      await assertStoreQuotable(tx, before);
      await recordForPrincipal(tx, principal, {
        action: "store_plan.deleted",
        vendorId: before.vendorId,
        productId: before.productId,
        mode: before.mode,
        at: now,
        data: { storePlanId: id, planId: before.planId },
      });
    })
    .catch((error: unknown) => {
      if (isForeignKeyViolation(error)) {
        throw new AppError(
          "invalid_request",
          defineMessage("orders or licenses use this store plan; unpublish it instead"),
        );
      }
      throw error;
    });
}

export interface StoreTermsFields {
  allowsOffline: boolean;
  offlineMinInterval: Interval | null;
  includedSupportLevel: string | null;
  perpetualIncludedInstances: number | null;
}

function storeTermsView(planId: string, row: Partial<StoreTermsFields> | undefined) {
  return {
    planId,
    allowsOffline: row?.allowsOffline ?? false,
    offlineMinInterval: row?.offlineMinInterval ?? null,
    includedSupportLevel: row?.includedSupportLevel ?? null,
    perpetualIncludedInstances: row?.perpetualIncludedInstances ?? null,
  };
}

export async function getStoreTerms(deps: BaseDeps, principal: Principal, planId: string) {
  const plan = await ownedPlan(deps.db, principal, planId);
  const [row] = await deps.db
    .select()
    .from(planStoreTerms)
    .where(
      and(
        eq(planStoreTerms.vendorId, plan.vendorId),
        eq(planStoreTerms.productId, plan.productId),
        eq(planStoreTerms.mode, plan.mode),
        eq(planStoreTerms.planId, plan.id),
      ),
    );
  return storeTermsView(plan.id, row);
}

export async function putStoreTerms(deps: BaseDeps, principal: Principal, planId: string, input: StoreTermsFields) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const plan = await ownedPlan(tx, principal, planId, "share");
    const scope = await writableProduct(tx, principal, plan.productId);
    if (plan.isSystem) {
      throw new AppError("not_sold_in_store", defineMessage("the plan {planId} is not sold in the store"), {
        planId: plan.id,
      });
    }
    const config = await storeConfig(tx, scope, "share");
    const minInterval = input.allowsOffline ? input.offlineMinInterval : null;
    if (minInterval !== null && !enabledIntervals(config).includes(minInterval)) {
      throw new AppError("interval_unavailable", defineMessage("this billing period is not offered"));
    }
    if (input.includedSupportLevel !== null) {
      const [level] = await tx
        .select({ id: supportLevels.id })
        .from(supportLevels)
        .where(
          and(
            eq(supportLevels.vendorId, scope.vendorId),
            eq(supportLevels.productId, scope.productId),
            eq(supportLevels.mode, scope.mode),
            eq(supportLevels.key, input.includedSupportLevel),
            isNull(supportLevels.archivedAt),
          ),
        );
      if (!level) {
        throw new AppError(
          "invalid_request",
          defineMessage("includedSupportLevel: no such support level"),
          {},
          { setting: "includedSupportLevel" },
        );
      }
    }
    if (input.perpetualIncludedInstances !== null) {
      await assertInstances(tx, scope, config, input.perpetualIncludedInstances);
    }
    const values = {
      allowsOffline: input.allowsOffline,
      offlineMinInterval: minInterval,
      includedSupportLevel: input.includedSupportLevel,
      perpetualIncludedInstances: input.perpetualIncludedInstances,
    };
    await tx
      .insert(planStoreTerms)
      .values({ ...scope, planId: plan.id, ...values, updatedAt: now })
      .onConflictDoUpdate({
        target: [planStoreTerms.vendorId, planStoreTerms.productId, planStoreTerms.mode, planStoreTerms.planId],
        set: { ...values, updatedAt: now },
      });
    await recordForPrincipal(tx, principal, {
      action: "plan_store_terms.updated",
      ...scope,
      at: now,
      data: { planId: plan.id },
    });
    return storeTermsView(plan.id, values);
  });
}
