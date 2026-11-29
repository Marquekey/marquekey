import type { Db, Tx } from "@marquekey/db";
import { productFeatures, productLimits } from "@marquekey/db/catalog";
import { and, eq, isNull } from "drizzle-orm";

export interface CatalogSnapshot {
  features: ReadonlyMap<string, { sellable: boolean }>;
  limits: ReadonlyMap<string, { featureCode: string | null }>;
}

export async function activeCatalog(
  db: Db | Tx,
  scope: { vendorId: string; productId: string },
): Promise<CatalogSnapshot> {
  const features = await db
    .select({ key: productFeatures.key, sellable: productFeatures.sellable })
    .from(productFeatures)
    .where(
      and(
        eq(productFeatures.vendorId, scope.vendorId),
        eq(productFeatures.productId, scope.productId),
        isNull(productFeatures.archivedAt),
      ),
    );
  const limits = await db
    .select({ key: productLimits.key, featureKey: productLimits.featureKey })
    .from(productLimits)
    .where(
      and(
        eq(productLimits.vendorId, scope.vendorId),
        eq(productLimits.productId, scope.productId),
        isNull(productLimits.archivedAt),
      ),
    );
  return {
    features: new Map(features.map((row) => [row.key, { sellable: row.sellable }])),
    limits: new Map(limits.map((row) => [row.key, { featureCode: row.featureKey }])),
  };
}

export function sellableCodes(catalog: CatalogSnapshot): string[] {
  return [...catalog.features].filter(([, feature]) => feature.sellable).map(([code]) => code);
}
