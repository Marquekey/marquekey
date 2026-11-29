import { HOSTNAME_PATTERN } from "@marquekey/db/domains";
import { defineMessage } from "@marquekey/i18n";
import * as oidc from "openid-client";
import { z } from "zod";
import type { Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { parseEmailAddress } from "../../users/users.service.ts";

const TOLERANCE_SECONDS = 120;
const GOOGLE_ISSUER = "https://accounts.google.com";
const ENTRA_HOST = "login.microsoftonline.com";
const ENTRA_SHARED_TENANTS = new Set(["common", "organizations", "consumers", "9188040d-6c67-4c5b-b112-36a304b66dad"]);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
const HOSTNAME = new RegExp(HOSTNAME_PATTERN);
const jwksCaches = new Map<string, { jwksUri: string; cache: oidc.ExportedJWKSCache }>();
const ASYMMETRIC_ALGORITHMS = new Set([
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
]);

export function forgetJwksCache(connectionId: string) {
  jwksCaches.delete(connectionId);
}

export function jwksCacheSize() {
  return jwksCaches.size;
}

export const OidcSettingsSchema = z.object({
  issuer: z.url({ protocol: /^https?$/ }).max(500),
  clientId: z.string().trim().min(1).max(500),
  scopes: z.array(z.string().regex(SCOPE)).min(1).max(20),
  emailClaim: z.string().trim().min(1).max(100),
  nameClaim: z.string().trim().min(1).max(100),
  tenantRestriction: z
    .object({ hd: z.string().max(253).optional(), tid: z.string().regex(GUID).optional() })
    .strict()
    .nullable(),
  allowMissingEmailVerified: z.boolean(),
  mfaAcrValues: z.array(z.string().min(1).max(200)).max(20),
});

export type OidcSettings = z.infer<typeof OidcSettingsSchema>;

export const OidcConfigSchema = OidcSettingsSchema.extend({
  discovery: z.object({
    authorizationEndpoint: z.url(),
    tokenEndpoint: z.url(),
    jwksUri: z.url(),
    tokenEndpointAuthMethods: z.array(z.string()),
    issParameterSupported: z.boolean(),
    idTokenSigningAlgs: z.array(z.string()).min(1).default(["RS256"]),
  }),
});

export type OidcConfig = z.infer<typeof OidcConfigSchema>;

export const OIDC_IDENTITY_FIELDS = ["issuer", "clientId", "tenantRestriction"] as const;

interface OidcIdentity {
  subject: string;
  email: string;
  name: string;
  emailVerified: boolean | null;
  idpMfa: boolean;
  authTime: number | null;
  claims: Record<string, unknown>;
}

type OutboundDeps = Pick<Deps, "outbound" | "now" | "config" | "db">;

function entraTenantOf(issuer: string): string | null {
  const url = new URL(issuer);
  if (url.hostname !== ENTRA_HOST) {
    return null;
  }
  return url.pathname.split("/")[1] ?? "";
}

function protocolFailure(error: unknown, fallback: "sso_invalid_response" | "idp_invalid_response"): never {
  if (error instanceof AppError) {
    throw error;
  }
  let cause: unknown = error;
  while (cause instanceof Error && !(cause instanceof OutboundError)) {
    cause = cause.cause;
  }
  if (cause instanceof OutboundError) {
    throw new AppError(
      cause.code === "invalid_response" ? "idp_invalid_response" : "idp_unreachable",
      defineMessage("the identity provider could not be reached"),
    );
  }
  const detail = error instanceof Error ? error.message : String(error);
  throw new AppError(fallback, defineMessage("the identity provider sent an invalid response: {detail}"), { detail });
}

export function checkIssuerRules(settings: OidcSettings): OidcSettings {
  if (!settings.scopes.includes("openid")) {
    throw new AppError("invalid_request", defineMessage("scopes: must include openid"), {}, { setting: "scopes" });
  }
  const hd = settings.tenantRestriction?.hd;
  if (hd !== undefined && !HOSTNAME.test(hd)) {
    throw new AppError(
      "invalid_request",
      defineMessage("tenantRestriction.hd: must be a domain name in lowercase"),
      {},
      { setting: "tenantRestriction.hd" },
    );
  }
  const entraTenant = entraTenantOf(settings.issuer);
  if (settings.issuer.replace(/\/$/, "") === GOOGLE_ISSUER && !hd) {
    throw new AppError(
      "invalid_request",
      defineMessage("tenantRestriction.hd: Google accounts need the hosted domain of your Google Workspace"),
      {},
      { setting: "tenantRestriction.hd" },
    );
  }
  if (entraTenant === null) {
    return settings;
  }
  if (ENTRA_SHARED_TENANTS.has(entraTenant) || !GUID.test(entraTenant)) {
    throw new AppError(
      "invalid_request",
      defineMessage("issuer: Entra ID needs the issuer of your tenant, not a shared one"),
      {},
      { setting: "issuer" },
    );
  }
  if (!["email", "upn"].includes(settings.emailClaim)) {
    throw new AppError(
      "invalid_request",
      defineMessage("emailClaim: with Entra ID use email (with xms_edov) or upn"),
      {},
      { setting: "emailClaim" },
    );
  }
  return { ...settings, tenantRestriction: { ...settings.tenantRestriction, tid: entraTenant } };
}

export async function discoverOidc(deps: OutboundDeps, settings: OidcSettings): Promise<OidcConfig["discovery"]> {
  const issuerUrl = new URL(settings.issuer);
  if (issuerUrl.protocol !== "https:" && !deps.outbound.allowsPlainHttp(issuerUrl)) {
    throw new AppError(
      "invalid_request",
      defineMessage("issuer: the identity provider must use https"),
      {},
      { setting: "issuer" },
    );
  }
  const configuration = await oidc
    .discovery(issuerUrl, settings.clientId, undefined, undefined, {
      [oidc.customFetch]: deps.outbound.fetch,
      execute: deps.outbound.allowsPlainHttp(issuerUrl) ? [oidc.allowInsecureRequests] : [],
    })
    .catch((error: unknown) => protocolFailure(error, "idp_invalid_response"));
  const metadata = configuration.serverMetadata();
  const endpoints = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri];
  const insecure = endpoints.find(
    (endpoint) => !endpoint || (!endpoint.startsWith("https://") && !deps.outbound.allowsPlainHttp(new URL(endpoint))),
  );
  if (insecure !== undefined || !metadata.authorization_endpoint || !metadata.token_endpoint || !metadata.jwks_uri) {
    throw new AppError(
      "idp_invalid_response",
      defineMessage("the discovery document must list https authorization, token and JWKS endpoints"),
    );
  }
  const idTokenSigningAlgs = (metadata.id_token_signing_alg_values_supported ?? ["RS256"]).filter((alg) =>
    ASYMMETRIC_ALGORITHMS.has(alg),
  );
  if (idTokenSigningAlgs.length === 0) {
    throw new AppError(
      "idp_invalid_response",
      defineMessage("the identity provider does not sign id_tokens with an asymmetric key"),
    );
  }
  return {
    idTokenSigningAlgs,
    authorizationEndpoint: metadata.authorization_endpoint,
    tokenEndpoint: metadata.token_endpoint,
    jwksUri: metadata.jwks_uri,
    tokenEndpointAuthMethods: metadata.token_endpoint_auth_methods_supported ?? [],
    issParameterSupported: metadata.authorization_response_iss_parameter_supported === true,
  };
}

function configurationFor(deps: OutboundDeps, config: OidcConfig, clientSecret: string | null) {
  const methods = config.discovery.tokenEndpointAuthMethods;
  const usesPost = methods.includes("client_secret_post") && !methods.includes("client_secret_basic");
  let authentication = oidc.None();
  if (clientSecret) {
    authentication = usesPost ? oidc.ClientSecretPost(clientSecret) : oidc.ClientSecretBasic(clientSecret);
  }
  const configuration = new oidc.Configuration(
    {
      issuer: config.issuer,
      authorization_endpoint: config.discovery.authorizationEndpoint,
      token_endpoint: config.discovery.tokenEndpoint,
      jwks_uri: config.discovery.jwksUri,
      authorization_response_iss_parameter_supported: config.discovery.issParameterSupported,
      id_token_signing_alg_values_supported: config.discovery.idTokenSigningAlgs,
    },
    config.clientId,
    {
      ...(clientSecret ? { client_secret: clientSecret } : {}),
      [oidc.clockSkew]: Math.round((deps.now().getTime() - Date.now()) / 1000),
      [oidc.clockTolerance]: TOLERANCE_SECONDS,
    },
    authentication,
  );
  configuration[oidc.customFetch] = deps.outbound.fetch;
  if (deps.outbound.allowsPlainHttp(new URL(config.issuer))) {
    oidc.allowInsecureRequests(configuration);
  }
  return configuration;
}

export function oidcRedirectUri(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/v1/auth/sso/oidc/callback/${connectionId}`;
}

export async function oidcAuthorizationUrl(
  deps: OutboundDeps,
  connection: { id: string; config: OidcConfig },
  request: { state: string; nonce: string; codeVerifier: string; isReauth: boolean },
): Promise<string> {
  const configuration = configurationFor(deps, connection.config, null);
  const url = oidc.buildAuthorizationUrl(configuration, {
    redirect_uri: oidcRedirectUri(deps.config.MARQUEKEY_PUBLIC_URL, connection.id),
    scope: connection.config.scopes.join(" "),
    state: request.state,
    nonce: request.nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(request.codeVerifier),
    code_challenge_method: "S256",
    ...(request.isReauth ? { prompt: "login", max_age: "0" } : {}),
  });
  return url.toString();
}

function stringClaim(claims: Record<string, unknown>, name: string): string | null {
  const value = claims[name];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: every validation of the id_token, in the order of OpenID Connect Core
export async function exchangeOidcCode(
  deps: OutboundDeps,
  connection: { id: string; config: OidcConfig; clientSecret: string },
  request: { state: string; nonce: string; codeVerifier: string; isReauth: boolean; search: string },
): Promise<OidcIdentity> {
  const config = connection.config;
  const configuration = configurationFor(deps, config, connection.clientSecret);
  oidc.enableNonRepudiationChecks(configuration);
  const cached = jwksCaches.get(connection.id);
  if (cached?.jwksUri === config.discovery.jwksUri) {
    oidc.setJwksCache(configuration, cached.cache);
  }
  const callbackUrl = new URL(`${oidcRedirectUri(deps.config.MARQUEKEY_PUBLIC_URL, connection.id)}${request.search}`);
  const tokens = await oidc
    .authorizationCodeGrant(configuration, callbackUrl, {
      pkceCodeVerifier: request.codeVerifier,
      expectedState: request.state,
      expectedNonce: request.nonce,
      idTokenExpected: true,
      ...(request.isReauth ? { maxAge: 0 } : {}),
    })
    .catch((error: unknown) => protocolFailure(error, "sso_invalid_response"));
  const exported = oidc.getJwksCache(configuration);
  if (exported) {
    jwksCaches.delete(connection.id);
    jwksCaches.set(connection.id, { jwksUri: config.discovery.jwksUri, cache: exported });
    const max = await instanceSetting(deps.db, "sso.jwksCacheConnections");
    const oldest = jwksCaches.size > max ? jwksCaches.keys().next().value : undefined;
    if (oldest !== undefined) {
      jwksCaches.delete(oldest);
    }
  }
  const claims: Record<string, unknown> = { ...tokens.claims() };
  const now = deps.now().getTime() / 1000;
  const authTime = typeof claims.auth_time === "number" ? claims.auth_time : null;
  const isFromTheFuture = [claims.iat, authTime].some(
    (value) => typeof value === "number" && value > now + TOLERANCE_SECONDS,
  );
  if (isFromTheFuture) {
    throw new AppError("sso_invalid_response", defineMessage("the token was issued in the future"));
  }
  const restriction = config.tenantRestriction;
  if (restriction?.hd && claims.hd !== restriction.hd) {
    throw new AppError(
      "sso_invalid_response",
      defineMessage("the account does not belong to the Google Workspace of the connection"),
    );
  }
  if (restriction?.tid && claims.tid !== restriction.tid) {
    throw new AppError(
      "sso_invalid_response",
      defineMessage("the account does not belong to the Entra ID tenant of the connection"),
    );
  }
  const rawEmail = stringClaim(claims, config.emailClaim);
  const email = rawEmail ? parseEmailAddress(rawEmail) : null;
  if (!email) {
    throw new AppError(
      "sso_invalid_response",
      defineMessage("the token has no valid email in the {emailClaim} claim"),
      {
        emailClaim: config.emailClaim,
      },
    );
  }
  const entraTenant = entraTenantOf(config.issuer);
  const isEntraVerified = entraTenant !== null && (config.emailClaim === "upn" || claims.xms_edov === true);
  if (entraTenant !== null && !isEntraVerified) {
    throw new AppError(
      "sso_email_not_verified",
      defineMessage("Entra ID did not confirm that the domain of the email is verified"),
    );
  }
  const isEmailClaim = entraTenant === null && config.emailClaim === "email";
  if (isEmailClaim && claims.email_verified === false) {
    throw new AppError("sso_email_not_verified", defineMessage("the identity provider says the email is not verified"));
  }
  const isEmailVerified = isEntraVerified || (isEmailClaim && claims.email_verified === true);
  const amr = Array.isArray(claims.amr) ? claims.amr : [];
  const acr = typeof claims.acr === "string" ? claims.acr : null;
  return {
    subject: String(claims.sub),
    email,
    name: (stringClaim(claims, config.nameClaim) ?? email.slice(0, email.indexOf("@"))).slice(0, 100),
    emailVerified: isEmailVerified ? true : null,
    idpMfa: amr.includes("mfa") || (acr !== null && config.mfaAcrValues.includes(acr)),
    authTime,
    claims,
  };
}
