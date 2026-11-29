import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("05", {
  export_in_progress: {
    status: 409,
    message: defineMessage("This vendor already has an export running"),
    nextStep: defineMessage("Wait for the running export to finish, then download it or ask for a new one"),
  },
  import_invalid: {
    status: 422,
    message: defineMessage("The file cannot be imported"),
    nextStep: defineMessage("Read the report, fix what it lists and upload the file again"),
  },
  imports_pending: {
    status: 409,
    message: defineMessage("This vendor has too many imports waiting to be applied"),
    nextStep: defineMessage("Apply or cancel one of the validated imports, then upload the file again"),
  },
  imports_busy: {
    status: 503,
    message: defineMessage("Too many imports are being unpacked right now"),
    nextStep: defineMessage("Try again in a few minutes"),
  },
  import_id_conflict: {
    status: 409,
    message: defineMessage("A record of the file already exists in this instance"),
    nextStep: defineMessage("Import the file into a new vendor without live licenses"),
  },
  vendor_moved: {
    status: 409,
    message: defineMessage("This vendor moved to its own server"),
    nextStep: defineMessage("Update the app to a release that talks to the new server"),
  },
  vendor_moving: {
    status: 409,
    message: defineMessage("This vendor is moving to self-hosted and its data is frozen"),
    nextStep: defineMessage("Make the change in the self-hosted server, or cancel the move"),
  },
});
