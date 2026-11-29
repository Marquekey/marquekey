import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  batch_too_large: {
    status: 413,
    message: defineMessage("The batch has more requests than the vendor allows"),
    nextStep: defineMessage("Split the batch into smaller files"),
  },
  activation_queued: {
    status: 409,
    message: defineMessage("The activation is queued in the relay"),
    nextStep: defineMessage("Export the relay, upload the file and import the answer, then activate again"),
  },
  relay_key_taken: {
    status: 409,
    message: defineMessage("Another relay is registered with this public key"),
    nextStep: defineMessage("Create the state folder of this relay again to get a new key"),
  },
  relay_signature_invalid: {
    status: 422,
    message: defineMessage("The batch is not signed by a relay of this product and mode"),
    nextStep: defineMessage("Export the batch again from a registered relay"),
  },
});
