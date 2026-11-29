import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("U", {
  update_in_progress: {
    status: 409,
    message: defineMessage("An update of the instance is already in progress"),
    nextStep: defineMessage("Wait for it to finish and reload the page"),
  },
  update_not_available: {
    status: 409,
    message: defineMessage("There is no newer version to update to"),
    nextStep: defineMessage("Reload the page to see the version the instance runs"),
  },
  panel_update_unavailable: {
    status: 409,
    message: defineMessage("This instance cannot be updated from the dashboard"),
    nextStep: defineMessage("Follow the steps on the Updates page, or update from the server's console"),
  },
  request_write_failed: {
    status: 503,
    message: defineMessage("The server could not leave the update request for the host"),
    nextStep: defineMessage("Check the disk and the update folder of the server, or update from its console"),
  },
});
