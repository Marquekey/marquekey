import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("03", {
  chat_url_invalid: {
    status: 422,
    message: defineMessage("The chat webhook address is not valid"),
    nextStep: defineMessage("Copy the incoming webhook address again from Slack, Discord or Teams"),
  },
  chat_name_taken: {
    status: 409,
    message: defineMessage("Another chat integration in this mode already has that name"),
    nextStep: defineMessage("Pick a different name"),
  },
  chat_limit_reached: {
    status: 409,
    message: defineMessage("This mode has reached its limit of chat integrations"),
    nextStep: defineMessage("Delete an integration you do not use, or ask the operator to raise the limit"),
  },
});
