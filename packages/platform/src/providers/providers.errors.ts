import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("08", {
  provider_mode_mismatch: {
    status: 422,
    message: defineMessage("The environment of the payment source does not match this mode"),
    nextStep: defineMessage("Use a sandbox account in test mode and a production account in live mode"),
  },
  provider_credentials_invalid: {
    status: 422,
    message: defineMessage("The payment provider did not accept these credentials"),
    nextStep: defineMessage("Paste an API key and a webhook secret of the account, then connect again"),
  },
  provider_unavailable: {
    status: 503,
    message: defineMessage("The payment provider did not answer"),
    nextStep: defineMessage("Try again in a moment; nothing was changed"),
  },
  provider_in_use: {
    status: 409,
    message: defineMessage("Live subscriptions still use this payment source"),
    nextStep: defineMessage("Wait for those subscriptions to end or disconnect with force"),
  },
  mapping_ref_in_use: {
    status: 409,
    message: defineMessage("This product, variant or price of the provider already has a mapping"),
    nextStep: defineMessage("Edit the existing mapping or pick another product of the provider"),
  },
  stripe_checkout_active: {
    status: 409,
    message: defineMessage("Stripe checkout sells this product in this mode"),
    nextStep: defineMessage("Turn off Stripe checkout before mapping a payment source, or keep the source unmapped"),
  },
});
