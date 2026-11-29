import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  wrong_recovery_key: {
    status: 422,
    message: defineMessage("This is not the recovery key of the instance"),
    nextStep: defineMessage("Paste the key you saved, or the content of the recovery key file"),
  },
  recovery_key_required: {
    status: 409,
    message: defineMessage("The instance has no recovery key"),
    nextStep: defineMessage("Save a recovery key in Backups before backing up the instance"),
  },
  backup_in_progress: {
    status: 409,
    message: defineMessage("A backup of the instance is already queued or running"),
    nextStep: defineMessage("Wait for it to finish and try again"),
  },
  backup_not_queued: {
    status: 409,
    message: defineMessage("The backup is not waiting to run"),
    nextStep: defineMessage("Reload the list of backups; another worker may have started it"),
  },
  backup_invalid: {
    status: 422,
    message: defineMessage("The backup cannot be opened with this recovery key"),
    nextStep: defineMessage(
      "Check that the file is a complete backup of this instance and that the key is its recovery key",
    ),
  },
  backup_newer_than_server: {
    status: 409,
    message: defineMessage("The backup comes from a newer version of Marquekey"),
    nextStep: defineMessage("Install the version of the backup or a later one, then restore again"),
  },
  restore_review_not_pending: {
    status: 409,
    message: defineMessage("There is no restore waiting for the review of the chain of trust"),
    nextStep: defineMessage("Reload the page; another operator may have confirmed it"),
  },
});
