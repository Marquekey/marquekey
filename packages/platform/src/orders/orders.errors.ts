import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  payment_failed: {
    status: 402,
    message: defineMessage("The charge for this change failed and nothing changed"),
    nextStep: defineMessage("Update the payment method and try again"),
  },
  change_in_progress: {
    status: 409,
    message: defineMessage("Another purchase or change of this license is waiting for payment"),
    nextStep: defineMessage("Finish or wait for that checkout to expire and try again"),
  },
  too_many_activations: {
    status: 409,
    message: defineMessage("The license has more active instances than the new terms allow"),
    nextStep: defineMessage("Deactivate instances first or keep more instances in the change"),
  },
  mixed_change: {
    status: 422,
    message: defineMessage("This change mixes upgrades and downgrades"),
    nextStep: defineMessage("Make the upgrade and the downgrade as separate changes"),
  },
  reseller_checkout_closed: {
    status: 409,
    message: defineMessage("This store does not take new purchases right now"),
    nextStep: defineMessage("Contact sales of this store"),
  },
});
