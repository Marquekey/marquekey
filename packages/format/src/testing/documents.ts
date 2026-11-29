import { formatBundle } from "../bundle.ts";
import { type CertificateClaims, signCertificate } from "../certificate.ts";
import { type SigningKey, sign } from "../composite.ts";
import type { VerifierConfig } from "../config.ts";
import { encodeBase64url, utf8 } from "../encoding.ts";
import { type DocumentMode, LICENSE_TYP } from "../grammar.ts";
import { JWS_DOMAIN, signCompactJws } from "../jws.ts";
import { encodePublicKey, publicKeyToJwk, thumbprint } from "../keys.ts";
import type { LicenseClaims, LicenseInput } from "../license.ts";
import { type RevocationClaims, signRevocation } from "../revocation.ts";
import { generateKey } from "./helpers.ts";

export const NOW = 1_792_310_400;
export const DAY = 86_400;
export const PRODUCT = "prod_01JB7P9K2A";
export const ISSUER_SUB = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M";

type KeyPair = Awaited<ReturnType<typeof generateKey>>;

export interface Chain {
  root: KeyPair & { kid: string };
  issuer: KeyPair;
  instanceJkt: string;
  config: VerifierConfig;
  certificate: CertificateClaims;
  license: LicenseClaims;
}

export async function signRawJws(header: string, payload: string, privateKey: SigningKey): Promise<string> {
  const signingInput = `${encodeBase64url(utf8(header))}.${encodeBase64url(utf8(payload))}`;
  return `${signingInput}.${await sign(privateKey, JWS_DOMAIN, utf8(signingInput))}`;
}

export async function createChain(mode: DocumentMode = "live"): Promise<Chain> {
  const rootPair = await generateKey();
  const root = { ...rootPair, kid: await thumbprint(rootPair.publicKey) };
  const issuer = await generateKey();
  const instanceJkt = await thumbprint((await generateKey()).publicKey);
  const encodedRoot = encodePublicKey(mode, root.publicKey);
  const otherRoot = encodePublicKey("live", (await generateKey()).publicKey);
  const config: VerifierConfig =
    mode === "dev"
      ? { product: PRODUCT, roots: [otherRoot], devRoot: encodedRoot, instance: instanceJkt }
      : { product: PRODUCT, roots: [encodedRoot], instance: instanceJkt };
  const certificate: CertificateClaims = {
    iss: root.kid,
    sub: ISSUER_SUB,
    aud: PRODUCT,
    mod: mode,
    cnf: { jwk: publicKeyToJwk(issuer.publicKey) },
    iat: NOW - 10 * DAY,
    nbf: NOW - 11 * DAY,
    exp: NOW + 365 * DAY,
    grace: 60 * DAY,
    cap: ["license.issue"],
    features: ["sso", "audit", "reports.extended"],
    limits: { seats: 2000, servers: 200 },
    mdl: 400 * DAY,
    mac: 1_000_000_000,
    name: "Acme Hosting",
  };
  const license: LicenseClaims = {
    iss: ISSUER_SUB,
    aud: PRODUCT,
    sub: "lic_01JB7R1N8C",
    jti: "doc_01JB7S3T5V",
    mod: mode,
    cnf: { jkt: instanceJkt },
    iat: NOW,
    nbf: NOW - 300,
    exp: NOW + 30 * DAY,
    grace: 14 * DAY,
    cte: NOW + 365 * DAY,
    plan: "plan_01JB7P9Z3D",
    cus: "cus_01JB7R0F1Q",
    features: ["sso", "audit"],
    limits: { seats: 25, servers: 3, "sso.users": 20 },
    term: { kind: "subscription", interval: "P1M" },
    src: "https://licenses.acme.com",
    meta: { regions: ["us", "eu"] },
    msv: 2,
  };
  return { root, issuer, instanceJkt, config, certificate, license };
}

export function signCertificateOf(chain: Chain, overrides: Partial<CertificateClaims> = {}): Promise<string> {
  return signCertificate({ ...chain.certificate, ...overrides }, chain.root.privateKey);
}

export function signLicenseOf(chain: Chain, overrides: Partial<LicenseInput> = {}): Promise<string> {
  const claims = { ...chain.license, ...overrides };
  return signCompactJws({ typ: LICENSE_TYP, kid: claims.iss, payload: claims }, chain.issuer.privateKey);
}

export function signRevocationOf(
  chain: Chain,
  overrides: Partial<RevocationClaims> = {},
  privateKey: SigningKey = chain.root.privateKey,
): Promise<string> {
  const claims: RevocationClaims = {
    iss: chain.root.kid,
    aud: PRODUCT,
    mod: chain.certificate.mod,
    iat: NOW,
    seq: NOW,
    revoked: [],
    ...overrides,
  };
  return signRevocation(claims, privateKey);
}

export async function bundleOf(chain: Chain, revocation?: string): Promise<string> {
  return formatBundle({
    leafTyp: LICENSE_TYP,
    certificate: await signCertificateOf(chain),
    leaf: await signLicenseOf(chain),
    ...(revocation === undefined ? {} : { revocation }),
  });
}
