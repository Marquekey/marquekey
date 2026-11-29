import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("01", {
  unauthenticated: {
    status: 401,
    message: defineMessage("A valid credential is required"),
    nextStep: defineMessage("Sign in, or send an API key in the Authorization header"),
  },
  panel_session_required: {
    status: 401,
    message: defineMessage("This action needs a signed-in dashboard session"),
    nextStep: defineMessage("Do it from the dashboard; API keys and CLI sessions cannot do it"),
  },
  credential_invalid: {
    status: 401,
    message: defineMessage("The credential is not valid"),
    nextStep: defineMessage("Check the key or token, or create a new one"),
  },
  credential_revoked: {
    status: 401,
    message: defineMessage("The credential was revoked"),
    nextStep: defineMessage("Create a new credential"),
  },
  credential_expired: {
    status: 401,
    message: defineMessage("The credential expired"),
    nextStep: defineMessage("Create a new credential"),
  },
  forbidden: {
    status: 403,
    message: defineMessage("You do not have permission for this action"),
    nextStep: defineMessage("Ask an owner or admin for the role or scope that allows it"),
  },
  invalid_origin: {
    status: 403,
    message: defineMessage("The request did not come from a page of this site"),
    nextStep: defineMessage("Reload the page in your browser and try again"),
  },
  second_factor_required: {
    status: 403,
    message: defineMessage("A second factor is required"),
    nextStep: defineMessage("Set up two-factor authentication to continue"),
  },
  reauth_required: {
    status: 403,
    message: defineMessage("This action needs you to confirm it is you"),
    nextStep: defineMessage("Confirm with your password or a passkey and try again"),
  },
  invalid_password: {
    status: 400,
    message: defineMessage("The password is not correct"),
    nextStep: defineMessage("Check the password and try again"),
  },
  invalid_passkey: {
    status: 400,
    message: defineMessage("The passkey was not accepted"),
    nextStep: defineMessage("Try again with a passkey registered to your account"),
  },
  invalid_second_factor: {
    status: 400,
    message: defineMessage("The code is not valid"),
    nextStep: defineMessage("Enter the current code of your authenticator app or a recovery code"),
  },
});
