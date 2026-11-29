import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("05", {
  vendor_slug_taken: {
    status: 409,
    message: defineMessage("Another vendor uses or used this slug"),
    nextStep: defineMessage("Choose another slug"),
  },
  vendor_slug_locked: {
    status: 409,
    message: defineMessage("The slug of this vendor can no longer change"),
    nextStep: defineMessage("The slug changes once, in the first days after the vendor is created"),
  },
  vendor_has_subscription: {
    status: 409,
    message: defineMessage("This vendor still has a subscription to a paid plan"),
    nextStep: defineMessage("Cancel the subscription in Billing, then delete the vendor"),
  },
});
