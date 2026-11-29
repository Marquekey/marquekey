import { brandDomains, brands } from "@marquekey/db/brands";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import type { GoLiveCheck } from "../infra/go-live.ts";
import { liveSettingsOf } from "../store-settings/store-settings.service.ts";

async function domainStatuses(deps: Deps, vendorId: string) {
  return deps.db
    .select({ status: brandDomains.status })
    .from(brandDomains)
    .innerJoin(brands, and(eq(brands.vendorId, brandDomains.vendorId), eq(brands.id, brandDomains.brandId)))
    .where(and(eq(brandDomains.vendorId, vendorId), isNull(brandDomains.resellerId), eq(brands.isDefault, true)));
}

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "brand_domain",
    owner: "brand-domains",
    label: defineMessage("The domains of the brand are verified"),
    required: async (deps, { vendorId, product }) => {
      const settings = await liveSettingsOf(deps.db, vendorId, product.id);
      if (settings?.storeEnabled !== true && settings?.portalEnabled !== true) {
        return false;
      }
      return (await domainStatuses(deps, vendorId)).length > 0;
    },
    done: async (deps, { vendorId }) =>
      (await domainStatuses(deps, vendorId)).every((row) => row.status === "verified" || row.status === "failing"),
  },
];
