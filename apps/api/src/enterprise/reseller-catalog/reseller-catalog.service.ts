import { productFeatures, productLimits } from "@marquekey/db/catalog";
import { products } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { ANY_FEATURE } from "@marquekey/format/schemas";
import { and, asc, eq, isNull } from "drizzle-orm";
import { featureView, limitView } from "../../catalog/catalog.service.ts";
import type { BaseDeps, Principal } from "../../infra/context.ts";
import { notFound } from "../../infra/errors.ts";
import { activeCeilings } from "../../plans/plans.terms.ts";

function narrowest(values: readonly (number | undefined)[]): number | null {
  const known = values.filter((value): value is number => value !== undefined);
  return known.length === 0 ? null : Math.min(...known);
}

export async function getResellerCatalog(deps: BaseDeps, principal: Principal) {
  if (principal.resellerId === null) {
    throw notFound("product");
  }
  const [row] = await deps.db
    .select({ id: products.id, name: products.name, slug: products.slug })
    .from(resellers)
    .innerJoin(products, and(eq(products.vendorId, resellers.vendorId), eq(products.id, resellers.productId)))
    .where(and(eq(resellers.vendorId, principal.vendorId), eq(resellers.id, principal.resellerId)));
  if (!row) {
    throw notFound("product");
  }
  const scope = { vendorId: principal.vendorId, productId: row.id, mode: principal.mode };
  const ceilings = await activeCeilings(deps.db, { ...scope, resellerId: principal.resellerId });
  const inCeiling = (code: string) =>
    ceilings.every((ceiling) => ceiling.features.includes(ANY_FEATURE) || ceiling.features.includes(code));
  const features = await deps.db
    .select()
    .from(productFeatures)
    .where(
      and(
        eq(productFeatures.vendorId, scope.vendorId),
        eq(productFeatures.productId, scope.productId),
        isNull(productFeatures.archivedAt),
      ),
    )
    .orderBy(asc(productFeatures.key));
  const limits = await deps.db
    .select()
    .from(productLimits)
    .where(
      and(
        eq(productLimits.vendorId, scope.vendorId),
        eq(productLimits.productId, scope.productId),
        isNull(productLimits.archivedAt),
      ),
    )
    .orderBy(asc(productLimits.key));
  return {
    product: row,
    features: features.filter((feature) => feature.sellable && inCeiling(feature.key)).map(featureView),
    limits: limits.map((limit) => ({
      ...limitView(limit),
      max: narrowest(ceilings.map((ceiling) => ceiling.limits[limit.key])),
    })),
    maxActivations: narrowest(ceilings.map((ceiling) => ceiling.mac)),
  };
}
