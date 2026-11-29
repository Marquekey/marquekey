import { X509Certificate } from "node:crypto";
import { defineMessage } from "@marquekey/i18n";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { DOMParser } from "@xmldom/xmldom";
import { z } from "zod";
import type { Deps } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { parseEmailAddress } from "../../users/users.service.ts";

const TOLERANCE_MS = 120_000;
const PROTOCOL_NS = "urn:oasis:names:tc:SAML:2.0:protocol";
const ASSERTION_NS = "urn:oasis:names:tc:SAML:2.0:assertion";
const METADATA_NS = "urn:oasis:names:tc:SAML:2.0:metadata";
const DSIG_NS = "http://www.w3.org/2000/09/xmldsig#";
const SUCCESS = "urn:oasis:names:tc:SAML:2.0:status:Success";
const BEARER = "urn:oasis:names:tc:SAML:2.0:cm:bearer";
const REDIRECT_BINDING = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";
const SIGNATURE_ALGORITHMS = new Set([
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha384",
  "http://www.w3.org/2001/04/xmldsig-more#rsa-sha512",
]);
const DIGEST_ALGORITHMS = new Set([
  "http://www.w3.org/2001/04/xmlenc#sha256",
  "http://www.w3.org/2001/04/xmldsig-more#sha384",
  "http://www.w3.org/2001/04/xmlenc#sha512",
]);

const NAME_ID_FORMATS = {
  persistent: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
  emailAddress: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
} as const;

export const SAML_NAME_ID_FORMATS = ["persistent", "emailAddress"] as const;

export const SamlConfigSchema = z.object({
  idpEntityId: z.string().trim().min(1).max(500),
  idpSsoUrl: z.url({ protocol: /^https?$/ }).max(2000),
  idpCertificates: z.array(z.string().min(1).max(20_000)).min(1).max(5),
  nameIdFormat: z.enum(SAML_NAME_ID_FORMATS),
  emailAttribute: z.string().trim().min(1).max(500),
  nameAttribute: z.string().trim().min(1).max(500),
  wantAssertionsSigned: z.literal(true),
  allowMissingEmailVerified: z.boolean(),
  requireMfaContext: z.array(z.string().trim().min(1).max(500)).max(20),
});

export type SamlConfig = z.infer<typeof SamlConfigSchema>;

export const SAML_IDENTITY_FIELDS = ["idpEntityId", "nameIdFormat"] as const;

interface SamlIdentity {
  subject: string;
  email: string;
  name: string;
  emailVerified: null;
  idpMfa: boolean;
  claims: Record<string, unknown>;
}

type OutboundDeps = Pick<Deps, "outbound">;
type PanelDeps = Pick<Deps, "config">;

function invalid(detail: string): AppError {
  return new AppError(
    "sso_invalid_response",
    defineMessage("the identity provider sent an invalid response: {detail}"),
    { detail },
  );
}

function parseXml(xml: string, onError: (detail: string) => AppError): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw onError("XML with a DTD or entities is not accepted");
  }
  const fail = (message: unknown) => {
    throw onError(`malformed XML: ${String(message).split("\n")[0]}`);
  };
  const document = new DOMParser({ errorHandler: { error: fail, fatalError: fail } }).parseFromString(xml, "text/xml");
  if (!document.documentElement) {
    throw onError("empty XML");
  }
  return document;
}

function children(parent: Element, namespace: string, localName: string): Element[] {
  return Array.from(parent.childNodes).filter(
    (node): node is Element =>
      node.nodeType === 1 && (node as Element).namespaceURI === namespace && (node as Element).localName === localName,
  );
}

function onlyChild(parent: Element, namespace: string, localName: string): Element | null {
  const found = children(parent, namespace, localName);
  return found.length === 1 ? (found[0] ?? null) : null;
}

function textOf(element: Element | null): string {
  return element?.textContent?.trim() ?? "";
}

function isWithin(now: number, notBefore: string | null, notOnOrAfter: string | null): boolean {
  const start = notBefore ? Date.parse(notBefore) : null;
  const end = notOnOrAfter ? Date.parse(notOnOrAfter) : null;
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return false;
  }
  return (start === null || now + TOLERANCE_MS >= start) && (end === null || now - TOLERANCE_MS < end);
}

export function normalizeCertificate(text: string): string {
  const body = text
    .replace(/-----(BEGIN|END) CERTIFICATE-----/g, "")
    .replace(/\s+/g, "")
    .trim();
  const pem = `-----BEGIN CERTIFICATE-----\n${body.replace(/.{64}/g, "$&\n").replace(/\n$/, "")}\n-----END CERTIFICATE-----\n`;
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    throw new AppError(
      "invalid_request",
      defineMessage("idpCertificates: each certificate must be an X.509 certificate in PEM"),
      {},
      { setting: "idpCertificates" },
    );
  }
  if (certificate.publicKey.asymmetricKeyType !== "rsa") {
    throw new AppError(
      "invalid_request",
      defineMessage("idpCertificates: the certificates must have RSA keys"),
      {},
      { setting: "idpCertificates" },
    );
  }
  return pem;
}

export function describeCertificate(pem: string) {
  const certificate = new X509Certificate(pem);
  return {
    pem,
    subject: certificate.subject,
    fingerprint: certificate.fingerprint256,
    notAfter: new Date(certificate.validTo).toISOString(),
  };
}

export function parseIdpMetadata(xml: string, setting: "idpMetadataXml" | "idpMetadataUrl" = "idpMetadataXml") {
  const metadataError = (detail: string) =>
    new AppError("invalid_request", defineMessage("idpMetadataXml: {detail}"), { detail }, { setting });
  const root = parseXml(xml, metadataError).documentElement;
  if (root.namespaceURI !== METADATA_NS || root.localName !== "EntityDescriptor") {
    throw metadataError("the metadata must be one EntityDescriptor");
  }
  const descriptor = onlyChild(root, METADATA_NS, "IDPSSODescriptor");
  const redirect = descriptor
    ? children(descriptor, METADATA_NS, "SingleSignOnService").find(
        (service) => service.getAttribute("Binding") === REDIRECT_BINDING,
      )
    : undefined;
  if (!descriptor || !redirect?.getAttribute("Location")) {
    throw metadataError("the metadata needs an IDPSSODescriptor with an HTTP-Redirect SingleSignOnService");
  }
  const certificates = children(descriptor, METADATA_NS, "KeyDescriptor")
    .filter((key) => key.getAttribute("use") !== "encryption")
    .flatMap((key) => Array.from(key.getElementsByTagNameNS(DSIG_NS, "X509Certificate")).map(textOf));
  if (certificates.length === 0) {
    throw metadataError("the metadata has no signing certificate");
  }
  return {
    idpEntityId: root.getAttribute("entityID") ?? "",
    idpSsoUrl: redirect.getAttribute("Location") ?? "",
    idpCertificates: [...new Set(certificates.map(normalizeCertificate))],
  };
}

export async function fetchIdpMetadata(deps: OutboundDeps, location: string): Promise<string> {
  const url = new URL(location);
  if (url.protocol !== "https:" && !deps.outbound.allowsPlainHttp(url)) {
    throw new AppError(
      "invalid_request",
      defineMessage("idpMetadataUrl: the metadata must use https"),
      {},
      { setting: "idpMetadataUrl" },
    );
  }
  const response = await deps.outbound.fetch(url, { method: "GET" }).catch((error: unknown) => {
    if (error instanceof OutboundError) {
      throw new AppError(
        error.code === "invalid_response" ? "idp_invalid_response" : "idp_unreachable",
        defineMessage("the metadata of the identity provider could not be read"),
        {},
        { setting: "idpMetadataUrl" },
      );
    }
    throw error;
  });
  if (!response.ok) {
    throw new AppError(
      "idp_invalid_response",
      defineMessage("the metadata URL answered {status}"),
      { status: response.status },
      { setting: "idpMetadataUrl" },
    );
  }
  return response.text();
}

export function samlMetadataUrl(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/v1/sso/saml/${connectionId}/metadata`;
}

export function samlAcsUrl(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/v1/sso/saml/${connectionId}/acs`;
}

function samlClient(
  deps: PanelDeps,
  connection: { id: string; config: SamlConfig },
  request: { requestId?: string; isReauth?: boolean; isResponseSigned?: boolean },
) {
  const entityId = samlMetadataUrl(deps.config.MARQUEKEY_PUBLIC_URL, connection.id);
  return new SAML({
    callbackUrl: samlAcsUrl(deps.config.MARQUEKEY_PUBLIC_URL, connection.id),
    entryPoint: connection.config.idpSsoUrl,
    issuer: entityId,
    audience: entityId,
    idpCert: connection.config.idpCertificates,
    identifierFormat: NAME_ID_FORMATS[connection.config.nameIdFormat],
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: request.isResponseSigned === true,
    acceptedClockSkewMs: -1,
    validateInResponseTo: ValidateInResponseTo.never,
    disableRequestedAuthnContext: true,
    forceAuthn: request.isReauth === true,
    signatureAlgorithm: "sha256",
    ...(request.requestId ? { generateUniqueId: () => request.requestId ?? "" } : {}),
  });
}

export function newSamlRequestId(): string {
  return `_${Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString("hex")}`;
}

export async function samlAuthorizationUrl(
  deps: PanelDeps,
  connection: { id: string; config: SamlConfig },
  request: { requestId: string; relayState: string; isReauth: boolean },
): Promise<string> {
  return samlClient(deps, connection, request).getAuthorizeUrlAsync(request.relayState, undefined, {});
}

export function samlServiceProviderMetadata(deps: PanelDeps, connection: { id: string; config: SamlConfig }) {
  return samlClient(deps, connection, {}).generateServiceProviderMetadata(null, null);
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: every validation of a SAML response, in the order of the SAML profile
export async function validateSamlResponse(
  deps: PanelDeps & Pick<Deps, "now">,
  connection: { id: string; config: SamlConfig },
  request: { samlResponse: string; requestId: string; requestedAt: Date; isReauth: boolean },
): Promise<SamlIdentity> {
  const config = connection.config;
  const acsUrl = samlAcsUrl(deps.config.MARQUEKEY_PUBLIC_URL, connection.id);
  const now = deps.now().getTime();
  const xml = Buffer.from(request.samlResponse, "base64").toString("utf8");
  const document = parseXml(xml, invalid);
  const algorithms = [
    ...Array.from(document.getElementsByTagNameNS(DSIG_NS, "SignatureMethod")).map((element) => ({
      algorithm: element.getAttribute("Algorithm") ?? "",
      allowed: SIGNATURE_ALGORITHMS,
    })),
    ...Array.from(document.getElementsByTagNameNS(DSIG_NS, "DigestMethod")).map((element) => ({
      algorithm: element.getAttribute("Algorithm") ?? "",
      allowed: DIGEST_ALGORITHMS,
    })),
  ];
  const weak = algorithms.find((entry) => !entry.allowed.has(entry.algorithm));
  if (weak) {
    throw invalid(`the signature algorithm ${weak.algorithm} is not accepted; use SHA-256 or stronger`);
  }
  const response = document.documentElement;
  if (response.namespaceURI !== PROTOCOL_NS || response.localName !== "Response") {
    throw invalid("the message is not a SAML Response");
  }
  const status = onlyChild(response, PROTOCOL_NS, "Status");
  const statusCode = status ? onlyChild(status, PROTOCOL_NS, "StatusCode") : null;
  if (statusCode?.getAttribute("Value") !== SUCCESS) {
    throw invalid(`the status is ${statusCode?.getAttribute("Value") ?? "missing"}`);
  }
  if (response.getAttribute("Destination") !== acsUrl) {
    throw invalid("the Destination is not the ACS of this connection");
  }
  if (textOf(onlyChild(response, ASSERTION_NS, "Issuer")) !== config.idpEntityId) {
    throw invalid("the Issuer of the response is not the identity provider of this connection");
  }
  if (response.getAttribute("InResponseTo") !== request.requestId) {
    throw invalid("the response does not answer this sign-in request");
  }
  const isResponseSigned = children(response, DSIG_NS, "Signature").length > 0;
  const validated = await samlClient(deps, connection, { isResponseSigned })
    .validatePostResponseAsync({ SAMLResponse: request.samlResponse })
    .catch((error: unknown) => {
      throw invalid(error instanceof Error ? error.message : String(error));
    });
  const signedXml = validated.profile?.getAssertionXml?.();
  if (!signedXml) {
    throw invalid("the response has no signed assertion");
  }
  const assertion = parseXml(signedXml, invalid).documentElement;
  if (textOf(onlyChild(assertion, ASSERTION_NS, "Issuer")) !== config.idpEntityId) {
    throw invalid("the Issuer of the assertion is not the identity provider of this connection");
  }
  const subject = onlyChild(assertion, ASSERTION_NS, "Subject");
  const nameId = subject ? onlyChild(subject, ASSERTION_NS, "NameID") : null;
  if (!subject || !textOf(nameId) || nameId?.getAttribute("Format") !== NAME_ID_FORMATS[config.nameIdFormat]) {
    throw invalid(`the NameID must have the format ${config.nameIdFormat}`);
  }
  const isConfirmed = children(subject, ASSERTION_NS, "SubjectConfirmation").some((confirmation) => {
    const data = onlyChild(confirmation, ASSERTION_NS, "SubjectConfirmationData");
    return (
      confirmation.getAttribute("Method") === BEARER &&
      data?.getAttribute("InResponseTo") === request.requestId &&
      data.getAttribute("Recipient") === acsUrl &&
      Boolean(data.getAttribute("NotOnOrAfter")) &&
      isWithin(now, data.getAttribute("NotBefore"), data.getAttribute("NotOnOrAfter"))
    );
  });
  if (!isConfirmed) {
    throw invalid("no bearer SubjectConfirmation answers this request for this ACS before it expires");
  }
  const conditions = onlyChild(assertion, ASSERTION_NS, "Conditions");
  if (!conditions || !isWithin(now, conditions.getAttribute("NotBefore"), conditions.getAttribute("NotOnOrAfter"))) {
    throw invalid("the assertion is not valid at this time");
  }
  const authn = onlyChild(assertion, ASSERTION_NS, "AuthnStatement");
  const authnInstant = Date.parse(authn?.getAttribute("AuthnInstant") ?? "");
  if (Number.isNaN(authnInstant)) {
    throw invalid("the assertion has no AuthnStatement");
  }
  if (request.isReauth && authnInstant < request.requestedAt.getTime() - TOLERANCE_MS) {
    throw invalid("the identity provider did not ask you to sign in again");
  }
  const context = authn ? onlyChild(authn, ASSERTION_NS, "AuthnContext") : null;
  const contextClass = textOf(context ? onlyChild(context, ASSERTION_NS, "AuthnContextClassRef") : null);
  const attributes: Record<string, string[]> = Object.create(null);
  for (const statement of children(assertion, ASSERTION_NS, "AttributeStatement")) {
    for (const attribute of children(statement, ASSERTION_NS, "Attribute")) {
      attributes[attribute.getAttribute("Name") ?? ""] = children(attribute, ASSERTION_NS, "AttributeValue").map(
        textOf,
      );
    }
  }
  const nameIdValue = textOf(nameId);
  const rawEmail =
    attributes[config.emailAttribute]?.[0] ?? (config.nameIdFormat === "emailAddress" ? nameIdValue : "");
  const email = parseEmailAddress(rawEmail);
  if (!email) {
    throw invalid(`the assertion has no valid email in the ${config.emailAttribute} attribute`);
  }
  const name = attributes[config.nameAttribute]?.[0]?.trim() || email.slice(0, email.indexOf("@"));
  return {
    subject: nameIdValue,
    email,
    name: name.slice(0, 100),
    emailVerified: null,
    idpMfa: contextClass !== "" && config.requireMfaContext.includes(contextClass),
    claims: {
      nameId: nameIdValue,
      nameIdFormat: config.nameIdFormat,
      authnInstant: new Date(authnInstant).toISOString(),
      authnContextClassRef: contextClass || null,
      attributes,
    },
  };
}
