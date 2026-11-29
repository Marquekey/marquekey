import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  mandatory_notification: {
    status: 422,
    message: defineMessage("This email cannot be turned off"),
    nextStep: defineMessage("Keep the email on; you can still turn off the in-app notification"),
  },
  notification_not_eligible: {
    status: 422,
    message: defineMessage("Your role does not receive this notification"),
    nextStep: defineMessage("Ask an owner or admin to change your role if you need it"),
  },
});
