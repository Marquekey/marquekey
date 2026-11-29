import type { Db, Tx } from "@marquekey/db";
import { plans } from "@marquekey/db/plans";
import { addons, type PriceKind, prices, supportLevels } from "@marquekey/db/store-pricing";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, type Column, count, eq, gt, inArray, isNull, notInArray, or, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { archivedFilter, resellerMatches } from "../infra/scope.ts";
import { ownedPlan } from "../plans/plans.service.ts";
import { assertWithinCeilings } from "../plans/plans.terms.ts";
import { assertStoreQuotable } from "./prices.quotable.ts";
import { type StoreConfig, type StoreScope, storeConfig, writableProduct } from "./prices.scope.ts";

export type PriceRow = typeof prices.$inferSelect;

const PRICES_ORDER: Keyset = { sort: prices.createdAt, id: prices.id, direction: "asc" };

const ENDED_SUBSCRIPTIONS = ["canceled", "incomplete_expired"] as const;

export function priceView(row: PriceRow) {
  return {
    id: row.id,
    productId: row.productId,
    kind: row.kind,
    planId: row.planId,
    featureKey: row.featureKey,
    monthlyAmount: row.monthlyAmount,
    onceAmount: row.onceAmount,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function visible(
  principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "resellerId" | "productIds">,
): SQL | undefined {
  const ids = principal.productIds;
  const ownPlans = sql`${prices.planId} in (select ${plans.id} from ${plans} where ${plans.vendorId} = ${principal.vendorId} and ${resellerMatches(plans.resellerId, principal)})`;
  return and(
    eq(prices.vendorId, principal.vendorId),
    eq(prices.mode, principal.mode),
    principal.resellerId === null ? or(isNull(prices.planId), ownPlans) : ownPlans,
    ids ? inArray(prices.productId, [...ids]) : undefined,
  );
}

async function ownedPrice(tx: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = tx
    .select()
    .from(prices)
    .where(and(visible(principal), eq(prices.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("price not found"));
  }
  return row;
}

export async function listPrices(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & {
    productId?: string | undefined;
    kind?: PriceKind | undefined;
    archived?: "include" | "only" | undefined;
  },
) {
  const window = await pageWindow(deps.db, request, "prc_");
  const rows = await deps.db
    .select()
    .from(prices)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(prices.productId, request.productId),
        request.kind === undefined ? undefined : eq(prices.kind, request.kind),
        archivedFilter(prices.archivedAt, request.archived),
        afterPosition(window, PRICES_ORDER),
      ),
    )
    .orderBy(...orderOf(PRICES_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), priceView);
}

export async function getPrice(deps: BaseDeps, principal: Principal, id: string) {
  return priceView(await ownedPrice(deps.db, principal, id));
}

export async function assertCalculatorSum(
  tx: Tx,
  scope: StoreScope,
  config: Pick<StoreConfig, "allFeaturesMonthly" | "pricingModels">,
) {
  if (config.allFeaturesMonthly === null || !config.pricingModels.includes("calculator")) {
    return;
  }
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${prices.monthlyAmount}), 0)` })
    .from(prices)
    .where(
      and(
        eq(prices.vendorId, scope.vendorId),
        eq(prices.productId, scope.productId),
        eq(prices.mode, scope.mode),
        eq(prices.kind, "feature"),
        isNull(prices.archivedAt),
      ),
    );
  const sum = Number(row?.total ?? 0);
  if (sum < config.allFeaturesMonthly) {
    throw new AppError(
      "invalid_store_prices",
      defineMessage("the offered features must add up to at least the price of every feature"),
      {},
      { sum, allFeaturesMonthly: config.allFeaturesMonthly },
    );
  }
}

export async function assertCurrencyChangeable(tx: Tx, scope: StoreScope) {
  const where = (table: { vendorId: Column; productId: Column; mode: Column }) =>
    and(eq(table.vendorId, scope.vendorId), eq(table.productId, scope.productId), eq(table.mode, scope.mode));
  const [priced] = await tx
    .select({ total: count() })
    .from(prices)
    .where(and(where(prices), isNull(prices.archivedAt)));
  const [addon] = await tx
    .select({ total: count() })
    .from(addons)
    .where(and(where(addons), isNull(addons.archivedAt)));
  const [support] = await tx
    .select({ total: count() })
    .from(supportLevels)
    .where(and(where(supportLevels), isNull(supportLevels.archivedAt), gt(supportLevels.monthlyAmount, 0)));
  const [live] = await tx
    .select({ total: count() })
    .from(subscriptions)
    .where(and(where(subscriptions), notInArray(subscriptions.status, [...ENDED_SUBSCRIPTIONS])));
  if ((priced?.total ?? 0) + (addon?.total ?? 0) + (support?.total ?? 0) + (live?.total ?? 0) > 0) {
    throw new AppError(
      "currency_in_use",
      defineMessage("the currency cannot change while prices, add-ons, support prices or subscriptions use it"),
    );
  }
}

export interface PriceInput {
  kind: PriceKind;
  planId?: string | undefined;
  featureKey?: string | undefined;
  monthlyAmount: number;
  onceAmount?: number | null | undefined;
}

async function assertSellable(tx: Tx, principal: Principal, scope: StoreScope, input: PriceInput) {
  if (
    (input.kind === "plan") !== (input.planId !== undefined) ||
    (input.kind === "feature") !== (input.featureKey !== undefined)
  ) {
    throw new AppError(
      "invalid_request",
      defineMessage("a plan price takes planId and a feature price takes featureKey"),
    );
  }
  if (input.kind === "feature" && input.onceAmount !== undefined && input.onceAmount !== null) {
    throw new AppError(
      "invalid_request",
      defineMessage("onceAmount: only a plan price can be perpetual"),
      {},
      { setting: "onceAmount" },
    );
  }
  if (input.kind === "plan") {
    const plan = await ownedPlan(tx, principal, input.planId as string, "share");
    if (plan.productId !== scope.productId) {
      throw new AppError("not_found", defineMessage("plan not found"));
    }
    if (plan.archivedAt !== null) {
      throw new AppError("plan_archived", defineMessage("the plan is archived"));
    }
    if (plan.isSystem || !plan.sellable) {
      throw new AppError("not_sold_in_store", defineMessage("the plan {planId} is not sold in the store"), {
        planId: plan.id,
      });
    }
    return;
  }
  const featureKey = input.featureKey as string;
  const feature = (await activeCatalog(tx, scope)).features.get(featureKey);
  if (!feature?.sellable || principal.resellerId !== null) {
    throw new AppError("not_sold_in_store", defineMessage("feature {featureKey} is not sold in the store"), {
      featureKey,
    });
  }
  await assertWithinCeilings(tx, scope, { features: [featureKey], limits: {}, maxActivations: 1 });
}

export async function createPrice(deps: BaseDeps, principal: Principal, productId: string, input: PriceInput) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const scope = await writableProduct(tx, principal, productId);
      const config = await storeConfig(tx, scope, "share");
      await assertSellable(tx, principal, scope, input);
      const [row] = await tx
        .insert(prices)
        .values({
          id: newId("prc_", now),
          ...scope,
          kind: input.kind,
          planId: input.planId ?? null,
          featureKey: input.featureKey ?? null,
          monthlyAmount: input.monthlyAmount,
          onceAmount: input.onceAmount ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      const created = row as PriceRow;
      if (created.kind === "feature") {
        await assertCalculatorSum(tx, scope, config);
      }
      await recordForPrincipal(tx, principal, {
        action: "price.created",
        ...scope,
        at: now,
        data: { priceId: created.id, kind: created.kind, planId: created.planId, featureKey: created.featureKey },
      });
      return priceView(created);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? priceExists(input.kind === "feature" ? "featureKey" : "planId") : error;
    });
}

const priceExists = (setting?: "planId" | "featureKey") =>
  new AppError(
    "price_exists",
    defineMessage("this plan or feature already has a price"),
    {},
    setting === undefined ? undefined : { setting },
  );

export async function updatePrice(
  deps: BaseDeps,
  principal: Principal,
  id: string,
  patch: { monthlyAmount?: number | undefined; onceAmount?: number | null | undefined },
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedPrice(tx, principal, id, "update");
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    const config = await storeConfig(tx, scope, "share");
    if (before.kind === "feature" && patch.onceAmount !== undefined && patch.onceAmount !== null) {
      throw new AppError(
        "invalid_request",
        defineMessage("onceAmount: only a plan price can be perpetual"),
        {},
        { setting: "onceAmount" },
      );
    }
    const values = {
      monthlyAmount: patch.monthlyAmount ?? before.monthlyAmount,
      onceAmount: patch.onceAmount === undefined ? before.onceAmount : patch.onceAmount,
    };
    const changed = (Object.keys(values) as (keyof typeof values)[]).filter((key) => values[key] !== before[key]);
    if (changed.length === 0) {
      return priceView(before);
    }
    const [row] = await tx
      .update(prices)
      .set({ ...values, updatedAt: now })
      .where(eq(prices.id, id))
      .returning();
    if (before.kind === "feature" && before.archivedAt === null) {
      await assertCalculatorSum(tx, scope, config);
    }
    await recordForPrincipal(tx, principal, {
      action: "price.updated",
      ...scope,
      at: now,
      data: { priceId: id, changed },
    });
    return priceView(row as PriceRow);
  });
}

export async function setPriceArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const before = await ownedPrice(tx, principal, id, "update");
      if ((before.archivedAt !== null) === archived) {
        return priceView(before);
      }
      const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
      const config = await storeConfig(tx, scope, "share");
      const [row] = await tx
        .update(prices)
        .set({ archivedAt: archived ? now : null, updatedAt: now })
        .where(eq(prices.id, id))
        .returning();
      if (before.kind === "feature") {
        await assertCalculatorSum(tx, scope, config);
      }
      if (archived) {
        await assertStoreQuotable(tx, scope);
      }
      await recordForPrincipal(tx, principal, {
        action: archived ? "price.archived" : "price.updated",
        ...scope,
        at: now,
        data: archived ? { priceId: id } : { priceId: id, changed: ["unarchived"] },
      });
      return priceView(row as PriceRow);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? priceExists() : error;
    });
}
