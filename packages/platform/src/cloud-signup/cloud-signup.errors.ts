import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("05", {
  signup_unavailable: {
    status: 503,
    message: defineMessage("Sign-up is not available right now"),
    nextStep: defineMessage("Try again later, or ask the operator to finish configuring sign-up"),
  },
  captcha_failed: {
    status: 400,
    message: defineMessage("The check that you are a person did not pass"),
    nextStep: defineMessage("Complete the check again and resend the form"),
  },
  email_not_verified: {
    status: 403,
    message: defineMessage("The email of this account is not verified"),
    nextStep: defineMessage("Open the link of the email we sent you, or ask for a new one"),
  },
  free_vendor_limit: {
    status: 409,
    message: defineMessage("You already own a vendor on the Dev plan"),
    nextStep: defineMessage(
      "Every vendor starts on the Dev plan and you can own one: move your Dev vendor to a paid plan, or keep the plan that ends, from its Billing",
    ),
  },
});
