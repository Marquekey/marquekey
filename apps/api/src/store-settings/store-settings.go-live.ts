import { defineMessage } from "@marquekey/i18n";
import type { GoLiveCheck } from "../infra/go-live.ts";
import { hasQuotablePlan } from "../prices/prices.quotable.ts";
import { liveSettingsOf } from "./store-settings.service.ts";

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "store_price",
    owner: "store-settings",
    label: defineMessage("A published plan with a price is ready for the store"),
    required: async (deps, { vendorId, product }) =>
      (await liveSettingsOf(deps.db, vendorId, product.id))?.storeEnabled === true,
    done: async (deps, { vendorId, product }) => {
      const settings = await liveSettingsOf(deps.db, vendorId, product.id);
      if (settings === null) {
        return false;
      }
      return hasQuotablePlan(deps.db, { vendorId, productId: product.id, mode: "live" }, settings);
    },
  },
];
