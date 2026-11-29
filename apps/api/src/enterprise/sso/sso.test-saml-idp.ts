import { inflateRawSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { createSelfSignedRsaCertificate } from "../../infra/outbound-http.test-ca.ts";

const NAME_ID_FORMAT_URNS = {
  persistent: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
  emailAddress: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
  transient: "urn:oasis:names:tc:SAML:2.0:nameid-format:transient",
} as const;
const SUCCESS = "urn:oasis:names:tc:SAML:2.0:status:Success";
const EXC_C14N = "http://www.w3.org/2001/10/xml-exc-c14n#";
const ENVELOPED = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";
const YEAR_MS = 365 * 86_400_000;

export interface SamlLogin {
  nameId: string;
  nameIdFormat?: keyof typeof NAME_ID_FORMAT_URNS;
  email?: string | null;
  name?: string;
  contextClass?: string;
  authnInstant?: Date;
  ignoresForceAuthn?: boolean;
}

export interface SamlTamper {
  signature?: "assertion" | "both" | "broken-response" | "none" | "foreign" | "sha1";
  status?: string;
  issuer?: string;
  assertionIssuer?: string;
  audience?: string;
  destination?: string;
  recipient?: string;
  inResponseTo?: string;
  assertionInResponseTo?: string;
  subjectExpiresInMs?: number;
  conditionsExpiresInMs?: number;
  conditionsNotBeforeInMs?: number;
  confirmationMethod?: string;
  withoutConditions?: boolean;
  twoAssertions?: boolean;
  wrapping?: "copied-signature" | "duplicate-id" | "altered-after-signing";
  doctype?: boolean;
}

interface SigningKey {
  certificate: string;
  privateKey: string;
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function randomId(prefix: string): string {
  return `${prefix}${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex")}`;
}

function sign(xml: string, element: "Assertion" | "Response", key: SigningKey, isWeak = false): string {
  const signer = new SignedXml({
    privateKey: key.privateKey,
    publicCert: key.certificate,
    signatureAlgorithm: `http://www.w3.org/${isWeak ? "2000/09/xmldsig#rsa-sha1" : "2001/04/xmldsig-more#rsa-sha256"}`,
    canonicalizationAlgorithm: EXC_C14N,
  });
  signer.addReference({
    xpath: `/*[local-name(.)='${element}']`,
    digestAlgorithm: isWeak ? "http://www.w3.org/2000/09/xmldsig#sha1" : "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: [ENVELOPED, EXC_C14N],
  });
  signer.computeSignature(xml, {
    location: { reference: `/*[local-name(.)='${element}']/*[local-name(.)='Issuer']`, action: "after" },
  });
  return signer.getSignedXml();
}

export async function createTestSamlIdp(options: { host: string; now: () => Date }) {
  const entityId = `https://${options.host}/realms/test`;
  const ssoUrl = `https://${options.host}/sso`;
  const metadataUrl = `https://${options.host}/metadata`;
  const keys = [await createSelfSignedRsaCertificate(options.host, new Date(options.now().getTime() + YEAR_MS))];
  const foreign = await createSelfSignedRsaCertificate("foreign.test", new Date(options.now().getTime() + YEAR_MS));

  function currentKey(): SigningKey {
    const key = keys.at(-1);
    if (!key) {
      throw new Error("the test SAML IdP has no key");
    }
    return key;
  }

  function metadataXml(withDoctype = false): string {
    const body = currentKey()
      .certificate.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "")
      .replace(/\s+/g, "");
    const doctype = withDoctype ? '<!DOCTYPE EntityDescriptor [<!ENTITY x SYSTEM "file:///etc/passwd">]>' : "";
    return `<?xml version="1.0"?>${doctype}<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
  <md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${body}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${ssoUrl}/post"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${ssoUrl}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
  }

  function readRequest(location: string) {
    const url = new URL(location);
    if (`${url.origin}${url.pathname}` !== ssoUrl) {
      throw new Error(`the test SAML IdP got a request for another URL: ${location}`);
    }
    const xml = inflateRawSync(Buffer.from(url.searchParams.get("SAMLRequest") ?? "", "base64")).toString("utf8");
    const request = new DOMParser().parseFromString(xml, "text/xml").documentElement;
    const issuer = request.getElementsByTagNameNS("urn:oasis:names:tc:SAML:2.0:assertion", "Issuer")[0];
    return {
      xml,
      id: request.getAttribute("ID") ?? "",
      acsUrl: request.getAttribute("AssertionConsumerServiceURL") ?? "",
      spEntityId: issuer?.textContent ?? "",
      isForceAuthn: request.getAttribute("ForceAuthn") === "true",
      relayState: url.searchParams.get("RelayState") ?? "",
    };
  }

  function assertionXml(
    request: ReturnType<typeof readRequest>,
    login: SamlLogin,
    tamper: SamlTamper,
    overrides: { id?: string; nameId?: string } = {},
  ): string {
    const now = options.now();
    const at = (offsetMs: number) => new Date(now.getTime() + offsetMs).toISOString();
    const conditions = tamper.withoutConditions
      ? ""
      : `<saml:Conditions NotBefore="${at(tamper.conditionsNotBeforeInMs ?? -60_000)}" NotOnOrAfter="${at(tamper.conditionsExpiresInMs ?? 300_000)}"><saml:AudienceRestriction><saml:Audience>${escapeXml(tamper.audience ?? request.spEntityId)}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`;
    const authnInstant =
      request.isForceAuthn && !login.ignoresForceAuthn ? now : (login.authnInstant ?? new Date(now.getTime() - 60_000));
    const inResponseTo = escapeXml(tamper.assertionInResponseTo ?? request.id);
    const email = login.email ?? null;
    const attributes = [
      email === null
        ? ""
        : `<saml:Attribute Name="email"><saml:AttributeValue>${escapeXml(email)}</saml:AttributeValue></saml:Attribute>`,
      `<saml:Attribute Name="name"><saml:AttributeValue>${escapeXml(login.name ?? "Saml Person")}</saml:AttributeValue></saml:Attribute>`,
    ].join("");
    return `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${overrides.id ?? randomId("_a")}" Version="2.0" IssueInstant="${now.toISOString()}"><saml:Issuer>${escapeXml(tamper.assertionIssuer ?? tamper.issuer ?? entityId)}</saml:Issuer><saml:Subject><saml:NameID Format="${NAME_ID_FORMAT_URNS[login.nameIdFormat ?? "persistent"]}">${escapeXml(overrides.nameId ?? login.nameId)}</saml:NameID><saml:SubjectConfirmation Method="${escapeXml(tamper.confirmationMethod ?? "urn:oasis:names:tc:SAML:2.0:cm:bearer")}"><saml:SubjectConfirmationData InResponseTo="${inResponseTo}" NotOnOrAfter="${at(tamper.subjectExpiresInMs ?? 300_000)}" Recipient="${escapeXml(tamper.recipient ?? request.acsUrl)}"/></saml:SubjectConfirmation></saml:Subject>${conditions}<saml:AuthnStatement AuthnInstant="${authnInstant.toISOString()}" SessionIndex="${randomId("_s")}"><saml:AuthnContext><saml:AuthnContextClassRef>${escapeXml(login.contextClass ?? "urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport")}</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement>${attributes}</saml:AttributeStatement></saml:Assertion>`;
  }

  function signedAssertion(xml: string, tamper: SamlTamper): string {
    const kind = tamper.signature ?? "assertion";
    if (kind === "none") {
      return xml;
    }
    if (kind === "foreign") {
      return sign(xml, "Assertion", foreign);
    }
    return sign(xml, "Assertion", currentKey(), kind === "sha1");
  }

  function assertionsOf(request: ReturnType<typeof readRequest>, login: SamlLogin, tamper: SamlTamper): string {
    const legit = signedAssertion(assertionXml(request, login, tamper), tamper);
    if (tamper.twoAssertions) {
      return `${legit}${signedAssertion(assertionXml(request, { ...login, nameId: `${login.nameId}-2` }, tamper), tamper)}`;
    }
    if (tamper.wrapping === "altered-after-signing") {
      return legit.replace(`>${escapeXml(login.nameId)}<`, ">intruder<");
    }
    if (!tamper.wrapping) {
      return legit;
    }
    const signature = legit.match(/<ds:Signature[\s\S]*<\/ds:Signature>/)?.[0] ?? "";
    const legitId = legit.match(/ ID="([^"]+)"/)?.[1] ?? "";
    const evil = assertionXml(request, login, tamper, {
      nameId: "intruder",
      ...(tamper.wrapping === "duplicate-id" ? { id: legitId } : {}),
    }).replace("</saml:Issuer>", `</saml:Issuer>${signature}`);
    return `<samlp:Extensions>${legit}</samlp:Extensions>${evil}`;
  }

  return {
    entityId,
    ssoUrl,
    metadataUrl,
    certificate: () => currentKey().certificate,
    metadataXml,
    readRequest,
    async rotateKey() {
      keys.push(await createSelfSignedRsaCertificate(options.host, new Date(options.now().getTime() + YEAR_MS)));
      return currentKey().certificate;
    },
    respond(location: string, login: SamlLogin, tamper: SamlTamper = {}) {
      const request = readRequest(location);
      const responseXml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${randomId("_r")}" Version="2.0" IssueInstant="${options.now().toISOString()}" Destination="${escapeXml(tamper.destination ?? request.acsUrl)}" InResponseTo="${escapeXml(tamper.inResponseTo ?? request.id)}"><saml:Issuer>${escapeXml(tamper.issuer ?? entityId)}</saml:Issuer><samlp:Status><samlp:StatusCode Value="${tamper.status ?? SUCCESS}"/></samlp:Status>${assertionsOf(request, login, tamper)}</samlp:Response>`;
      const isResponseSigned = tamper.signature === "both" || tamper.signature === "broken-response";
      const responseSigned = isResponseSigned ? sign(responseXml, "Response", currentKey()) : responseXml;
      const signed =
        tamper.signature === "broken-response"
          ? responseSigned.replace(/(<samlp:Response [^>]*IssueInstant=")[^"]+"/, `$1${new Date(0).toISOString()}"`)
          : responseSigned;
      const xml = tamper.doctype ? `<!DOCTYPE Response [<!ENTITY x "x">]>${signed}` : signed;
      return {
        acsUrl: request.acsUrl,
        requestId: request.id,
        isForceAuthn: request.isForceAuthn,
        form: { SAMLResponse: Buffer.from(xml).toString("base64"), RelayState: request.relayState },
      };
    },
    handle(request: Request): Response {
      if (new URL(request.url).pathname === "/metadata") {
        return new Response(metadataXml(), { headers: { "content-type": "application/samlmetadata+xml" } });
      }
      return new Response("not found", { status: 404 });
    },
  };
}
