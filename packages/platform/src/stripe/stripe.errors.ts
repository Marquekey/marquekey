import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  invalid_webhook_signature: {
    status: 400,
    message: defineMessage("The webhook signature is not valid or is older than five minutes"),
    nextStep: defineMessage("Check the signing secret of the endpoint and the clock of the sender"),
  },
  stripe_in_use: {
    status: 409,
    message: defineMessage("Live subscriptions still use this Stripe connection"),
    nextStep: defineMessage("Cancel those subscriptions first or disconnect with force"),
  },
  stripe_account_in_use: {
    status: 409,
    message: defineMessage("This Stripe account in test mode is already connected to another test mode"),
    nextStep: defineMessage("Use a Stripe sandbox for each test mode"),
  },
  stripe_account_mismatch: {
    status: 422,
    message: defineMessage("The Stripe account is not the one of this connection"),
    nextStep: defineMessage("Reconnect with the same Stripe account or create a new connection"),
  },
  stripe_key_invalid: {
    status: 422,
    message: defineMessage("Stripe did not accept this key"),
    nextStep: defineMessage("Paste a restricted key of the Stripe account, starting with rk_test_ or rk_live_"),
  },
  stripe_permissions_missing: {
    status: 422,
    message: defineMessage("The Stripe key is missing permissions the store needs"),
    nextStep: defineMessage("Create a restricted key with the listed permissions and connect again"),
  },
  stripe_unavailable: {
    status: 503,
    message: defineMessage("Stripe did not answer"),
    nextStep: defineMessage("Try again in a moment; nothing was changed"),
  },
  stripe_connect_unavailable: {
    status: 409,
    message: defineMessage("Stripe Connect is not set up on this server"),
    nextStep: defineMessage("Connect with a restricted key, or ask the operator of the instance to set up Connect"),
  },
  stripe_oauth_failed: {
    status: 422,
    message: defineMessage("The Stripe authorization could not be completed"),
    nextStep: defineMessage("Start the connection again from the dashboard"),
  },
});
