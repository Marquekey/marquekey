import { brandAssets, brands } from "@marquekey/db/brands";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull } from "drizzle-orm";
import type { GoLiveCheck } from "../infra/go-live.ts";
import { liveSettingsOf } from "../store-settings/store-settings.service.ts";

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "brand_logo",
    owner: "brand",
    label: defineMessage("The brand has a name and a logo"),
    required: async (deps, { vendorId, product }) => {
      const settings = await liveSettingsOf(deps.db, vendorId, product.id);
      return settings?.storeEnabled === true || settings?.portalEnabled === true;
    },
    done: async (deps, { vendorId }) => {
      const [row] = await deps.db
        .select({ id: brands.id })
        .from(brands)
        .innerJoin(
          brandAssets,
          and(
            eq(brandAssets.vendorId, brands.vendorId),
            eq(brandAssets.brandId, brands.id),
            eq(brandAssets.kind, "logo_light"),
          ),
        )
        .where(and(eq(brands.vendorId, vendorId), eq(brands.isDefault, true), isNull(brands.resellerId)))
        .limit(1);
      return row !== undefined;
    },
  },
];
