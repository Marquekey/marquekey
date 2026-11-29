import { brandDomains, brands } from "@marquekey/db/brands";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import type { FixtureContext } from "@marquekey/db/testing/fixtures";
import { seedSharedProduct } from "@marquekey/db/testing/seed-product";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";

export async function seed(base: FixtureContext) {
  const ctx = await seedSharedProduct(base);
  const db = drizzle(ctx.sql);
  const { vendorId, resellerId } = ctx.tenant;
  const [existing] = await db
    .select()
    .from(brands)
    .where(
      and(
        eq(brands.vendorId, vendorId),
        resellerId === null ? isNull(brands.resellerId) : eq(brands.resellerId, resellerId),
      ),
    );
  const brand = existing ?? (await makeBrand(ctx));
  const [domain] = await db
    .select({ id: brandDomains.id })
    .from(brandDomains)
    .where(eq(brandDomains.brandId, brand.id));
  if (!domain) {
    await makeBrandDomain(ctx, { brand, purpose: "email" });
  }
}
