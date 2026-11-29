import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = {
  ...defineErrors("01", {
    issuer_unavailable: {
      status: 503,
      message: defineMessage("This mode has no active issuer with a valid certificate"),
      nextStep: defineMessage("Keep the current document and try again; the vendor must install a certificate"),
    },
    issuer_sub_taken: {
      status: 409,
      message: defineMessage("This issuer id is already certified with another key"),
      nextStep: defineMessage("Use a different issuer id, or reuse the original key"),
    },
    revocation_regression: {
      status: 409,
      message: defineMessage("The revocation list would drop an issuer that is still trusted"),
      nextStep: defineMessage("Upload a list that keeps every issuer whose certificate has not expired"),
    },
    root_required: {
      status: 409,
      message: defineMessage("This must be signed with a root that is not on the server"),
      nextStep: defineMessage("Sign it with the root app or the root file"),
    },
    revocation_list_full: {
      status: 409,
      message: defineMessage("The revocation list of this root is full"),
      nextStep: defineMessage("Wait until revoked certificates expire, or move to a new root"),
    },
    root_exists: {
      status: 409,
      message: defineMessage("This mode already has an active root"),
      nextStep: defineMessage("Rotate the issuer instead, or mark the root as compromised before creating a new one"),
    },
    invalid_root_file: {
      status: 422,
      message: defineMessage("The root file does not match the public key of this mode"),
      nextStep: defineMessage("Use the backup file created for this product and mode"),
    },
    key_exists: {
      status: 409,
      message: defineMessage("An issuer key with this id already exists"),
      nextStep: defineMessage("Create the key with another id"),
    },
    certificate_missing: {
      status: 409,
      message: defineMessage("The issuer key has no certificate installed"),
      nextStep: defineMessage("Install the certificate signed by the root first"),
    },
    key_retired: {
      status: 409,
      message: defineMessage("The issuer key is retired"),
      nextStep: defineMessage("Use the active issuer key"),
    },
    exceeds_issuer_certificate: {
      status: 422,
      message: defineMessage("The features or limits are outside the issuer certificate"),
      nextStep: defineMessage("Reduce them, or install a certificate that covers them"),
    },
    invalid_revocation_list: {
      status: 422,
      message: defineMessage("The revocation list is not valid for this product and mode"),
      nextStep: defineMessage("Upload the revocation list signed by the root of this product and mode"),
    },
    invalid_issuer_request: {
      status: 422,
      message: defineMessage("The issuer request is not valid for this root"),
      nextStep: defineMessage("Generate the request again on the server of this product and mode"),
    },
    invalid_certificate: {
      status: 422,
      message: defineMessage("The certificate is not valid for this issuer key"),
      nextStep: defineMessage("Install the certificate signed by the root of this product and mode for this key"),
    },
  }),
  ...defineErrors("07", {
    root_limit_reached: {
      status: 409,
      message: defineMessage("This mode already has the most active roots allowed"),
      nextStep: defineMessage("Retire a root before adding another one"),
    },
    root_last_active: {
      status: 409,
      message: defineMessage("This is the only active root of the mode"),
      nextStep: defineMessage("Add another root before retiring this one"),
    },
    root_adoption_low: {
      status: 409,
      message: defineMessage("Too few activations run a version that embeds the new root"),
      nextStep: defineMessage("Wait for more instances to update, or confirm with force"),
    },
  }),
};
