import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("05", {
  billing_not_configured: {
    status: 409,
    message: defineMessage("Billing is not set up on this instance"),
    nextStep: defineMessage("Your current plan keeps working; ask the operator to finish setting up Stripe"),
  },
  billing_key_invalid: {
    status: 422,
    message: defineMessage("Stripe did not accept this key"),
    nextStep: defineMessage("Paste a secret or restricted key of the Stripe account, starting with sk_ or rk_"),
  },
  billing_settings_changed: {
    status: 409,
    message: defineMessage("The billing settings changed while this was being saved"),
    nextStep: defineMessage("Reload the page and save again"),
  },
  billing_has_subscriptions: {
    status: 409,
    message: defineMessage("Some vendors still have a live subscription in Stripe"),
    nextStep: defineMessage("Cancel those subscriptions or move the vendors to another plan first"),
  },
  billing_no_customer: {
    status: 409,
    message: defineMessage("This vendor has no payments yet"),
    nextStep: defineMessage("Choose a plan first"),
  },
  subscription_exists: {
    status: 409,
    message: defineMessage("This vendor already has a subscription"),
    nextStep: defineMessage("Change the plan of the subscription instead of starting a new checkout"),
  },
  subscription_required: {
    status: 409,
    message: defineMessage("This vendor has no subscription"),
    nextStep: defineMessage("Start one with a checkout"),
  },
  payment_required: {
    status: 402,
    message: defineMessage("The last payment of this vendor failed"),
    nextStep: defineMessage("Update the payment method in Billing and try again"),
  },
  plan_managed_by_operator: {
    status: 409,
    message: defineMessage("The plan of this vendor is managed by the operator"),
    nextStep: defineMessage("Contact the operator to change it"),
  },
});
