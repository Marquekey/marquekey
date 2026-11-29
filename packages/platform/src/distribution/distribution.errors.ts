import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  brand_schema_invalid: {
    status: 422,
    message: defineMessage("The brand does not match the brand schema of the product"),
    nextStep: defineMessage("Fix the field named in the response"),
  },
  brand_asset_invalid: {
    status: 422,
    message: defineMessage("The asset is outside the slots or the size limits of the brand schema"),
    nextStep: defineMessage("Upload an asset for a slot of the schema and within its size limit"),
  },
  distribution_schema_invalid: {
    status: 422,
    message: defineMessage("The brand schema is not a valid JSON Schema for this product"),
    nextStep: defineMessage("Fix the keyword named in the response"),
  },
  distribution_schema_missing: {
    status: 409,
    message: defineMessage("This product has no brand schema yet"),
    nextStep: defineMessage("Create the brand schema of the product first"),
  },
  distribution_issuer_missing: {
    status: 409,
    message: defineMessage("This product and mode have no active distribution issuer"),
    nextStep: defineMessage("Create a distribution issuer first"),
  },
  distribution_brand_not_signed: {
    status: 409,
    message: defineMessage("This version of the brand is not signed"),
    nextStep: defineMessage("Sign the brand first"),
  },
  distribution_root_signature_required: {
    status: 409,
    message: defineMessage("The key of this distribution issuer lives in the root app"),
    nextStep: defineMessage("Sign the request of this response in the root app and send the token back"),
  },
  distribution_signature_invalid: {
    status: 422,
    message: defineMessage("The token is not a signature of this brand by its distribution issuer"),
    nextStep: defineMessage("Sign the request of the current version again in the root app"),
  },
});
