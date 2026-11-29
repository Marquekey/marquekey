import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  mode_mismatch: {
    status: 422,
    message: defineMessage("The key or credential belongs to another mode"),
    nextStep: defineMessage("Use the test key with test mode and the live key with live mode"),
  },
  invalid_license_key: {
    status: 401,
    message: defineMessage("The license key does not exist or was rotated"),
    nextStep: defineMessage("Use the current key of the license, or ask the vendor for a new one"),
  },
  license_suspended: {
    status: 409,
    message: defineMessage("The license is suspended"),
    nextStep: defineMessage("Contact the vendor to resume it"),
  },
  license_revoked: {
    status: 409,
    message: defineMessage("The license was revoked"),
    nextStep: defineMessage("Contact the vendor"),
  },
  license_ended: {
    status: 409,
    message: defineMessage("The license reached the end of its term"),
    nextStep: defineMessage("Renew the license with the vendor"),
  },
  license_mismatch: {
    status: 422,
    message: defineMessage("The offline request does not belong to this license"),
    nextStep: defineMessage("Upload the request to the license whose key created it"),
  },
  invalid_transition: {
    status: 409,
    message: defineMessage("The license cannot change to that state"),
    nextStep: defineMessage("Check the current state of the license"),
  },
  invalid_contract_end: {
    status: 422,
    message: defineMessage("The end of the contract does not fit the term of the license"),
    nextStep: defineMessage("Give a future date to a fixed license and none to a perpetual one"),
  },
  license_has_activations: {
    status: 409,
    message: defineMessage("The license has activations or issued documents and cannot be deleted"),
    nextStep: defineMessage("Revoke the license to keep its history"),
  },
  license_in_use: {
    status: 409,
    message: defineMessage(
      "The license is held by orders, subscriptions, trials, usage, downloads or simulator runs and cannot be deleted",
    ),
    nextStep: defineMessage("Revoke the license to keep its history"),
  },
  document_too_large: {
    status: 422,
    message: defineMessage("The signed document of a license would not fit the format"),
    nextStep: defineMessage(
      "Sell fewer features, use fewer limits or shorten the metadata of the plan and its licenses",
    ),
  },
  bulk_selection_changed: {
    status: 409,
    message: defineMessage("The selection changed since the preview"),
    nextStep: defineMessage("Preview the operation again before applying it"),
  },
});
