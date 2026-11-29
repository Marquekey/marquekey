import { defineMessage } from "@marquekey/i18n";
import { defineErrors } from "../entries.ts";

export const ERRORS = defineErrors("07", {
  sso_domain_not_verified: {
    status: 422,
    message: defineMessage("The email domain of this connection is not verified"),
    nextStep: defineMessage("Verify the domain first"),
  },
  sso_unavailable: {
    status: 403,
    message: defineMessage("This SSO connection is not available"),
    nextStep: defineMessage("Sign in with your own method, or ask the owner of the vendor to activate the connection"),
  },
  sso_invalid_request: {
    status: 400,
    message: defineMessage("This SSO sign-in is not valid in this browser or has expired"),
    nextStep: defineMessage("Start the sign-in again from the same browser"),
  },
  sso_invalid_response: {
    status: 401,
    message: defineMessage("The identity provider sent an answer that is not valid"),
    nextStep: defineMessage("Try again; if it keeps failing, ask the owner to test the connection"),
  },
  sso_email_not_in_domains: {
    status: 403,
    message: defineMessage("The email is not in a verified domain of this SSO connection"),
    nextStep: defineMessage("Sign in with an account of the domains of the connection"),
  },
  sso_email_not_verified: {
    status: 403,
    message: defineMessage("The identity provider did not confirm the email"),
    nextStep: defineMessage("Ask your identity provider administrator to verify your email"),
  },
  sso_invitation_required: {
    status: 403,
    message: defineMessage("This vendor only lets invited people in through SSO"),
    nextStep: defineMessage("Ask an administrator of the vendor for an invitation"),
  },
  sso_membership_deactivated: {
    status: 403,
    message: defineMessage("Your directory deactivated your membership in this vendor"),
    nextStep: defineMessage("Ask the administrator of your identity provider to reactivate your account"),
  },
  sso_required: {
    status: 403,
    message: defineMessage("This vendor requires signing in with its SSO"),
    nextStep: defineMessage("Sign in with the SSO of the vendor"),
  },
  own_login_required: {
    status: 403,
    message: defineMessage("This session comes from the SSO of another vendor"),
    nextStep: defineMessage("Sign in with your own method or with the SSO of this vendor"),
  },
  sso_domain_taken: {
    status: 409,
    message: defineMessage("This domain belongs to another SSO connection"),
    nextStep: defineMessage("Remove the domain from the other connection first"),
  },
  sso_connection_changed: {
    status: 409,
    message: defineMessage("The SSO connection changed while you were editing it"),
    nextStep: defineMessage("Reload the connection and try again"),
  },
  sso_connection_not_ready: {
    status: 409,
    message: defineMessage("The SSO connection is not ready to activate"),
    nextStep: defineMessage("Test it after its last identity change and attach a verified domain"),
  },
  sso_connection_required: {
    status: 409,
    message: defineMessage("Requiring SSO needs an active SSO connection"),
    nextStep: defineMessage("Activate an SSO connection first"),
  },
  sso_identity_taken: {
    status: 409,
    message: defineMessage("This SSO account is already linked to another person"),
    nextStep: defineMessage("Sign in with the account linked to it, or ask the owner to unlink it"),
  },
  idp_unreachable: {
    status: 502,
    message: defineMessage("The identity provider could not be reached"),
    nextStep: defineMessage("Check the issuer or the metadata URL and try again"),
  },
  idp_invalid_response: {
    status: 502,
    message: defineMessage("The identity provider answered with something that is not valid"),
    nextStep: defineMessage("Check the discovery document or the metadata of the identity provider"),
  },
});
