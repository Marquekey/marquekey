import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  trial_pending: {
    status: 404,
    message: defineMessage("The trial request has not been approved yet"),
    nextStep: defineMessage("Keep waiting; the instance claims again until the trial is ready"),
  },
  activation_code_invalid: {
    status: 422,
    message: defineMessage("The activation code is not valid or has expired"),
    nextStep: defineMessage("Check the code or ask the vendor for a new one"),
  },
  trial_used: {
    status: 409,
    message: defineMessage("This customer, instance or key already had a trial of this product"),
    nextStep: defineMessage("Buy a license or contact sales for a longer evaluation"),
  },
  managed_by_trial: {
    status: 409,
    message: defineMessage("A trial started from the product only works online"),
    nextStep: defineMessage("Connect the instance to the network or convert the trial first"),
  },
  trial_request_expired: {
    status: 422,
    message: defineMessage("The trial request is too old"),
    nextStep: defineMessage("Start the trial again from the product"),
  },
  trial_request_not_found: {
    status: 404,
    message: defineMessage("The trial request does not exist or has expired"),
    nextStep: defineMessage("Start the trial again from the product"),
  },
  trial_extension_limit: {
    status: 422,
    message: defineMessage("The extension goes past the most a trial can be extended"),
    nextStep: defineMessage("Extend by the days that are left or convert the trial"),
  },
  trial_rate_limited: {
    status: 429,
    message: defineMessage("Too many trials from this address today"),
    nextStep: defineMessage("Try again tomorrow or contact sales"),
  },
});
