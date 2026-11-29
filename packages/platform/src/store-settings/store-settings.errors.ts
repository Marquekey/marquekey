import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  product_required: {
    status: 400,
    message: defineMessage("This host serves several products and the request does not name one"),
    nextStep: defineMessage("Send the product id or slug in the product parameter"),
  },
  store_disabled: {
    status: 404,
    message: defineMessage("The store is not available"),
    nextStep: defineMessage("Contact the vendor to buy or renew"),
  },
  portal_disabled: {
    status: 404,
    message: defineMessage("The customer portal is not available"),
    nextStep: defineMessage("Contact the vendor to manage your licenses"),
  },
  store_not_configured: {
    status: 409,
    message: defineMessage("The store is missing what this switch needs"),
    nextStep: defineMessage("Connect Stripe for this mode and give at least one published plan a price"),
  },
  checkout_disabled: {
    status: 409,
    message: defineMessage("Checkout is turned off for this product"),
    nextStep: defineMessage("Turn on checkout in the store settings or contact the vendor"),
  },
  trials_disabled: {
    status: 409,
    message: defineMessage("Trials are turned off for this product"),
    nextStep: defineMessage("Turn on trials in the store settings or contact the vendor"),
  },
  payment_links_disabled: {
    status: 409,
    message: defineMessage("Payment links are turned off for this product"),
    nextStep: defineMessage("Turn on payment links in the store settings"),
  },
  contact_sales_disabled: {
    status: 409,
    message: defineMessage("Contact sales is turned off for this product"),
    nextStep: defineMessage("Turn on contact sales in the store settings or write to the vendor"),
  },
  provider_checkout_active: {
    status: 409,
    message: defineMessage("An external payment source sells this product in this mode"),
    nextStep: defineMessage("Turn off the external payment source or keep Stripe checkout off"),
  },
});
