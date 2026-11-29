import type { Db, Tx } from "@marquekey/db";
import { plans } from "@marquekey/db/plans";
import { prices, storePlans } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, exists, isNull, or, sql } from "drizzle-orm";
import { AppError } from "../infra/errors.ts";
import type { StoreScope } from "./prices.scope.ts";

type QuoteConfig = Pick<typeof storeSettings.$inferSelect, "pricingModels" | "allFeaturesMonthly">;

async function calculatorQuotable(db: Db | Tx, scope: StoreScope, next: QuoteConfig): Promise<boolean> {
  if (!next.pricingModels.includes("calculator")) {
    return false;
  }
  if (next.allFeaturesMonthly !== null) {
    return true;
  }
  const [row] = await db
    .select({ id: prices.id })
    .from(prices)
    .where(
      and(
        eq(prices.vendorId, scope.vendorId),
        eq(prices.productId, scope.productId),
        eq(prices.mode, scope.mode),
        eq(prices.kind, "feature"),
        isNull(prices.archivedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function hasQuotablePlan(db: Db | Tx, scope: StoreScope, next: QuoteConfig): Promise<boolean> {
  const priced = !(await calculatorQuotable(db, scope, next));
  const [row] = await db
    .select({ id: storePlans.id })
    .from(storePlans)
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, storePlans.vendorId),
        eq(plans.productId, storePlans.productId),
        eq(plans.mode, storePlans.mode),
        eq(plans.id, storePlans.planId),
        isNull(plans.archivedAt),
      ),
    )
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        eq(storePlans.isPublished, true),
        priced
          ? or(
              eq(storePlans.contactSalesOnly, true),
              next.pricingModels.includes("plans")
                ? exists(
                    db
                      .select({ one: sql`1` })
                      .from(prices)
                      .where(
                        and(
                          eq(prices.vendorId, storePlans.vendorId),
                          eq(prices.productId, storePlans.productId),
                          eq(prices.mode, storePlans.mode),
                          eq(prices.kind, "plan"),
                          eq(prices.planId, storePlans.planId),
                          isNull(prices.archivedAt),
                        ),
                      ),
                  )
                : undefined,
            )
          : undefined,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export async function assertStoreQuotable(tx: Tx, scope: StoreScope) {
  const [settings] = await tx
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    )
    .for("update");
  if (settings?.storeEnabled && !(await hasQuotablePlan(tx, scope, settings))) {
    throw new AppError(
      "store_not_configured",
      defineMessage("The store is on and needs at least one published plan with a price"),
      {},
      { items: [{ switch: "storeEnabled", missing: ["published_plan"] }] },
    );
  }
}
