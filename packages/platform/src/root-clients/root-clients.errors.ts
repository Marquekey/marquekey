import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  client_slug_taken: {
    status: 409,
    message: defineMessage("Another client of the root app already uses this slug"),
    nextStep: defineMessage("Choose a different slug"),
  },
  client_archived: {
    status: 409,
    message: defineMessage("This client is archived"),
    nextStep: defineMessage("Unarchive the client first"),
  },
  client_in_use: {
    status: 409,
    message: defineMessage("This client has certificates"),
    nextStep: defineMessage("Archive the client instead of deleting it"),
  },
  invalid_client: {
    status: 422,
    message: defineMessage("The certificate needs an active client of the root app"),
    nextStep: defineMessage("Choose an active client"),
  },
});
