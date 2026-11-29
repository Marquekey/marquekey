import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  kms_unavailable: {
    status: 503,
    message: defineMessage("The key management service does not answer"),
    nextStep: defineMessage("The server keeps the current document and tries again"),
  },
  kms_key_wrong_algorithm: {
    status: 422,
    message: defineMessage("The key in the key management service has the wrong algorithm"),
    nextStep: defineMessage("Use an ML-DSA-65 key and an Ed25519 key"),
  },
  kms_message_too_large: {
    status: 503,
    message: defineMessage("The document is larger than the key management service signs"),
    nextStep: defineMessage("Reduce the document or move the key out of the key management service"),
  },
  kms_key_in_use: {
    status: 409,
    message: defineMessage("This key management service key is already in use"),
    nextStep: defineMessage("Rotate what signs with it to another key, or add a different key"),
  },
});
