import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  storage_destination_in_use: {
    status: 409,
    message: defineMessage("The destination receives backups or keeps copies of them"),
    nextStep: defineMessage("Stop copying backups to it and wait for its copies to expire, then delete it"),
  },
  storage_destination_limit: {
    status: 409,
    message: defineMessage("The instance reached its limit of storage destinations"),
    nextStep: defineMessage("Delete a destination you no longer use, or raise the limit in the settings"),
  },
  storage_destination_unreachable: {
    status: 422,
    message: defineMessage("The storage destination did not accept the test"),
    nextStep: defineMessage("Check the endpoint, the bucket and the access key, then test again"),
  },
});
