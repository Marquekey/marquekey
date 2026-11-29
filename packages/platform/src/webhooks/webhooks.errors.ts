import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  webhook_url_invalid: {
    status: 422,
    message: defineMessage("The webhook URL is not valid"),
    nextStep: defineMessage("Use an HTTPS URL without credentials and with a host name or a public address"),
  },
  webhook_delivery_pending: {
    status: 409,
    message: defineMessage("This delivery has not finished yet"),
    nextStep: defineMessage("Wait for the delivery to succeed or run out of retries before sending it again"),
  },
  webhook_limit_reached: {
    status: 409,
    message: defineMessage("This mode has reached its limit of webhooks"),
    nextStep: defineMessage("Delete a webhook you do not use, or ask the operator to raise the limit"),
  },
});
