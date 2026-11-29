import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  currency_in_use: {
    status: 409,
    message: defineMessage("The currency cannot change while prices or live subscriptions use it"),
    nextStep: defineMessage("Archive the prices and end the subscriptions in this currency first"),
  },
  plan_in_store: {
    status: 409,
    message: defineMessage("Published store plans use this plan"),
    nextStep: defineMessage("Unpublish or move those store plans first"),
  },
  invalid_store_prices: {
    status: 422,
    message: defineMessage("The features on sale add up to less than the all-features price"),
    nextStep: defineMessage("Raise the feature prices or lower the all-features price"),
  },
  invalid_quantity: {
    status: 422,
    message: defineMessage("The quantity is outside what this product sells"),
    nextStep: defineMessage("Choose a quantity between the minimum and the maximum shown"),
  },
  invalid_addon: {
    status: 422,
    message: defineMessage("This add-on cannot be bought with this selection"),
    nextStep: defineMessage("Check that the plan includes the feature the add-on needs and the units allowed"),
  },
  interval_unavailable: {
    status: 422,
    message: defineMessage("This billing period is not offered"),
    nextStep: defineMessage("Choose one of the billing periods shown in the store"),
  },
  not_sold_in_store: {
    status: 422,
    message: defineMessage("This plan or feature is not sold in the store"),
    nextStep: defineMessage("Choose a published plan or contact sales"),
  },
  price_exists: {
    status: 409,
    message: defineMessage("This plan or feature already has a price"),
    nextStep: defineMessage("Update the existing price or archive it first"),
  },
  support_level_exists: {
    status: 409,
    message: defineMessage("A support level with this key already exists"),
    nextStep: defineMessage("Use another key"),
  },
  support_level_in_use: {
    status: 409,
    message: defineMessage("A plan includes this support level"),
    nextStep: defineMessage("Choose another included level in the store terms of those plans first"),
  },
});
