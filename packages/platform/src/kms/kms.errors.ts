import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  kms_unavailable: {
    status: 503,
    message: defineMessage("The key management service does not answer"),
    nextStep: defineMessage("The server keeps the current document and tries again"),
  },
  kms_key_not_ed25519: {
    status: 422,
    message: defineMessage("The key in the key management service is not Ed25519"),
    nextStep: defineMessage("Create an Ed25519 key in the key management service and use it"),
  },
  kms_key_in_use: {
    status: 409,
    message: defineMessage("This key management service key is already in use"),
    nextStep: defineMessage("Rotate what signs with it to another key, or add a different key"),
  },
});
