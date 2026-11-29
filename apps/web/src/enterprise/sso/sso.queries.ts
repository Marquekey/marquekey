import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { ApiError, authRequest } from "@marquekey/ui/api-error.ts";
import type { QueryClient } from "@tanstack/react-query";
import { goTo } from "../../infra/go-to.ts";
import { pagedQuery } from "../../infra/paged.ts";

type SsoStatus = "draft" | "active" | "disabled";

interface ConnectionBase {
  id: string;
  name: string;
  status: SsoStatus;
  allowMissingEmailVerified: boolean;
  jitProvisioning: boolean;
  domains: { id: string; hostname: string; isVerified: boolean }[];
  isTested: boolean;
  lastTestPassedAt: string | null;
  identityChangedAt: string | null;
  firstActivatedAt: string | null;
  createdAt: string;
}

interface OidcConnection extends ConnectionBase {
  protocol: "oidc";
  issuer: string;
  clientId: string;
  scopes: string[];
  emailClaim: string;
  nameClaim: string;
  redirectUrl: string;
}

interface SamlConnection extends ConnectionBase {
  protocol: "saml";
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertificates: { pem: string; subject: string; fingerprint: string; notAfter: string }[];
  nameIdFormat: "persistent" | "emailAddress";
  emailAttribute: string;
  nameAttribute: string;
  spEntityId: string;
  spMetadataUrl: string;
  acsUrl: string;
}

export type SsoConnection = OidcConnection | SamlConnection;

export interface SsoTestResult {
  passed: boolean;
  error: string | null;
  subject: string | null;
  email: string | null;
  name: string | null;
  emailVerified: boolean | null;
  idpMfa: boolean;
  emailInDomains: boolean;
  claims: Record<string, unknown>;
  testedAt: string;
}

export interface Discovered {
  items: { connectionId: string; name: string }[];
}

export const SSO_KEY = ["sso"] as const;

export const ssoConnectionsQuery = pagedQuery<SsoConnection>([...SSO_KEY, "list"], "/v1/sso/connections");

const SSO_ERRORS: Record<string, MessageDescriptor> = {
  sso_invalid_request: msg`This sign-in expired or started in another browser. Start it again from this browser.`,
  sso_invalid_response: msg`Your identity provider sent an answer that Marquekey cannot accept. Try again, or ask the owner of your vendor to test the connection.`,
  sso_email_not_in_domains: msg`Your email is not in a domain of this SSO connection. Sign in with your work account.`,
  sso_email_not_verified: msg`Your identity provider did not confirm your email. Ask your IT team to verify it.`,
  sso_invitation_required: msg`This vendor only lets invited people in. Ask an administrator for an invitation.`,
  sso_membership_deactivated: msg`Your directory deactivated your account in this vendor. Ask your IT team to reactivate it.`,
  sso_unavailable: msg`This SSO connection is not available right now. Sign in with your email and password instead.`,
  feature_not_licensed: msg`New SSO accounts are paused because SSO is not in the license. People who already signed in with SSO can keep doing so.`,
  marquekey_limit_reached: msg`This vendor reached the number of SSO users its license allows. Ask the owner to raise it.`,
  forbidden: msg`This account cannot sign in here. Ask an administrator of the vendor.`,
  idp_unreachable: msg`Marquekey could not reach your identity provider. Try again in a few minutes.`,
};

export function ssoErrorMessage(code: string | undefined): MessageDescriptor {
  return (code && SSO_ERRORS[code]) || msg`The SSO sign-in did not finish. Start it again.`;
}

export async function startSso(connectionId: string, purpose: "login" | "test" | "reauth", returnPath: string) {
  const { url } = await authRequest<{ url: string }>("POST", "/sso/start", { connectionId, purpose, returnPath });
  goTo(url);
}

export function ssoLoginPathOf(error: unknown): string | null {
  if (!(error instanceof ApiError) || (error.code !== "sso_required" && error.code !== "own_login_required")) {
    return null;
  }
  const path = error.problem.ssoLoginPath;
  return typeof path === "string" ? path : null;
}

export function goToSsoWhenRequired(queryClient: QueryClient) {
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "error") {
      goTo(ssoLoginPathOf(event.action.error));
    }
  });
}
