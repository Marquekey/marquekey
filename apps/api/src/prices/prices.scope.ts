import type { Db, Tx } from "@marquekey/db";
import { DEFAULT_INTERVALS, type PricingModel, type StoreInterval, storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import type { Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { vendorSetting } from "../infra/settings.ts";

export interface StoreScope {
  vendorId: string;
  productId: string;
  mode: string;
  resellerId?: string | null;
}

export interface StoreConfig {
  currency: string;
  pricingModels: readonly PricingModel[];
  intervals: readonly StoreInterval[];
  allFeaturesMonthly: number | null;
  instancesMax: number | null;
}

export async function writableProduct(tx: Tx, principal: Principal, productId: string): Promise<StoreScope> {
  const product = await ownedProduct(tx, principal, productId, "update");
  if (product.archivedAt !== null) {
    throw new AppError("product_archived", defineMessage("the product is archived"));
  }
  return { vendorId: principal.vendorId, productId, mode: principal.mode, resellerId: principal.resellerId };
}

export async function storeConfig(db: Db | Tx, scope: StoreScope, lock?: "share"): Promise<StoreConfig> {
  const query = db
    .select()
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  const [row] = lock ? await query.for(lock) : await query;
  return {
    currency: row?.currency ?? "usd",
    pricingModels: row?.pricingModels ?? ["plans"],
    intervals: row?.intervals ?? DEFAULT_INTERVALS,
    allFeaturesMonthly: row?.allFeaturesMonthly ?? null,
    instancesMax: row?.instancesMax ?? null,
  };
}

export async function renewalMarginDays(tx: Tx, scope: StoreScope) {
  const [row] = await tx
    .select({ days: storeSettings.renewalMarginDays })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  return row?.days ?? (await vendorSetting(tx, scope.vendorId, "store.renewalMarginDays"));
}

export function enabledIntervals(config: Pick<StoreConfig, "intervals">) {
  return config.intervals.filter((entry) => entry.enabled).map((entry) => entry.interval);
}
