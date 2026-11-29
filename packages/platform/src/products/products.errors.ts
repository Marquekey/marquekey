import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  unknown_product: {
    status: 422,
    message: defineMessage("The product does not exist or does not match the license"),
    nextStep: defineMessage("Check the product slug and the public key configured in the app"),
  },
  product_archived: {
    status: 409,
    message: defineMessage("The product is archived"),
    nextStep: defineMessage("Unarchive the product to use it again"),
  },
  catalog_requires_live: {
    status: 403,
    message: defineMessage("Changing the catalog needs permission over live mode"),
    nextStep: defineMessage("Use an owner or admin account, or an API key with live access"),
  },
  catalog_in_use: {
    status: 409,
    message: defineMessage("A plan or an active license uses this feature or limit"),
    nextStep: defineMessage("Remove it from those plans and licenses before archiving it"),
  },
  invalid_metadata: {
    status: 422,
    message: defineMessage("The metadata does not match the schema or exceeds the size limit"),
    nextStep: defineMessage("Fix the metadata to match the schema of the product"),
  },
  invalid_feature_key: {
    status: 422,
    message: defineMessage("The feature or limit id is not valid"),
    nextStep: defineMessage("Use letters, digits, underscores and dots, starting with a lowercase letter"),
  },
  live_not_ready: {
    status: 409,
    message: defineMessage("Live mode is not ready"),
    nextStep: defineMessage("Finish the pending items of Go live first"),
  },
  host_in_use: {
    status: 409,
    message: defineMessage("Active documents use this host"),
    nextStep: defineMessage("Add the replacement host and wait for those documents to renew, then remove this one"),
  },
  host_not_verified: {
    status: 422,
    message: defineMessage("The host is not verified"),
    nextStep: defineMessage("Add the TXT record shown for the host and verify it first"),
  },
  product_exists: {
    status: 409,
    message: defineMessage("A product with this slug already exists"),
    nextStep: defineMessage("Choose another slug"),
  },
  catalog_exists: {
    status: 409,
    message: defineMessage("A feature or limit with this id already exists"),
    nextStep: defineMessage("Edit the existing one, or choose another id; archived ids cannot be reused"),
  },
  catalog_limit_reached: {
    status: 409,
    message: defineMessage("The instance limit for this item was reached"),
    nextStep: defineMessage("Archive items you do not use, or ask the operator of the instance to raise the setting"),
  },
  host_taken: {
    status: 409,
    message: defineMessage("The host is already used"),
    nextStep: defineMessage("Use another host, or remove it from the account that has it"),
  },
  wrong_host: {
    status: 403,
    message: defineMessage("This host belongs to another reseller"),
    nextStep: defineMessage("Use the host of your own account"),
  },
});
