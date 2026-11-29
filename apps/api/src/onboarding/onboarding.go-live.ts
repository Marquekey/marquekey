import { defineMessage } from "@marquekey/i18n";
import type { GoLiveCheck } from "../infra/go-live.ts";
import { liveSettingsOf } from "../store-settings/store-settings.service.ts";

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "sale_channel",
    owner: "onboarding",
    label: defineMessage("The product is sold through assisted sales, or the store is on in live mode"),
    required: async () => true,
    done: async (deps, { vendorId, product }) => {
      if (product.saleMode === "sales_led") {
        return true;
      }
      const settings = await liveSettingsOf(deps.db, vendorId, product.id);
      return settings?.storeEnabled === true || settings?.contactSalesEnabled === true;
    },
  },
  {
    id: "snippet_live",
    owner: "onboarding",
    label: defineMessage("The snippet in your app uses the live public key"),
    required: async () => false,
    done: async () => false,
  },
];
