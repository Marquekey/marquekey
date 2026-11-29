import { COMPOSITE_ALGORITHM, type SigningKey, sign } from "../src/composite.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "../src/encoding.ts";
import {
  type CertificateClaims,
  formatBundle,
  type LicenseClaims,
  publicKeyToJwk,
  type RevocationClaims,
  signCertificate,
  signLicense,
} from "../src/sign.ts";
import { DAY, ISSUER_SUB, NOW } from "../src/testing/documents.ts";
import type { VectorKey, VectorKeys } from "./vectors.keys.ts";
import {
  type BundleExpected,
  type BundleInput,
  EMPTY_STATE,
  LICENSE_SUB,
  LICENSE_TYP,
  PRODUCT,
  type Vector,
} from "./vectors.model.ts";

export { DAY, ISSUER_SUB, NOW };
export const OTHER_ISSUER_SUB = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0N";

export async function signJwsBytes(header: string, payload: Uint8Array, privateKey: SigningKey): Promise<string> {
  const signingInput = `${encodeBase64url(utf8(header))}.${encodeBase64url(payload)}`;
  return `${signingInput}.${await sign(privateKey, "jws:v1", utf8(signingInput))}`;
}

export function signJwsText(header: string, payload: string, privateKey: SigningKey): Promise<string> {
  return signJwsBytes(header, utf8(payload), privateKey);
}

export function headerOf(typ: string, kid: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ alg: COMPOSITE_ALGORITHM, typ, kid, ...extra });
}

export function splitJws(token: string): { header: string; payload: string; signature: Uint8Array } {
  const [header = "", payload = "", signature = ""] = token.split(".");
  return { header, payload, signature: decodeBase64url(signature) };
}

export function alterSignature(token: string): string {
  const { header, payload, signature } = splitJws(token);
  const altered = new Uint8Array(signature);
  altered[0] = (altered[0] ?? 0) ^ 1;
  return `${header}.${payload}.${encodeBase64url(altered)}`;
}

export function licenseBundle(certificate: string, leaf: string, revocation?: string): string {
  return formatBundle({
    leafTyp: LICENSE_TYP,
    certificate,
    leaf,
    ...(revocation === undefined ? {} : { revocation }),
  });
}

export function rawBundle(...parts: string[]): string {
  return ["mkb1", ...parts].join("~");
}

export function sha256Base64url(text: string): Promise<string> {
  return crypto.subtle.digest("SHA-256", utf8(text)).then((digest) => encodeBase64url(new Uint8Array(digest)));
}

export async function nonceFor(name: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(`marquekey-vectors/v1/nonce/${name}`)));
  return encodeBase64url(digest.subarray(0, 16));
}

export function bundleVector(
  id: string,
  description: string,
  input: BundleInput,
  expected: BundleExpected | { result: "error"; code: string; cause?: string },
  extra: Pick<Vector, "build" | "fabricated" | "recipe"> = {},
): Vector {
  return { id, kind: "bundle", description, ...extra, input, expected };
}

export function errorVector(id: string, description: string, input: BundleInput, code: string): Vector {
  return bundleVector(id, description, input, { result: "error", code });
}

export type VectorContext = Awaited<ReturnType<typeof createContext>>;

export async function createContext(keys: VectorKeys) {
  const rootLive = keys["root-live"];
  const certificate: CertificateClaims = {
    iss: rootLive.kid,
    sub: ISSUER_SUB,
    aud: PRODUCT,
    mod: "live",
    cnf: { jwk: publicKeyToJwk(keys.issuer.publicKey) },
    iat: NOW - 10 * DAY,
    nbf: NOW - 11 * DAY,
    exp: NOW + 365 * DAY,
    grace: 60 * DAY,
    cap: ["license.issue"],
    features: ["audit", "reports.extended", "sso"],
    limits: { seats: 2000, servers: 200 },
    mdl: 400 * DAY,
    mac: 1_000_000_000,
    name: "Vectors Issuer",
  };
  const license: LicenseClaims = {
    iss: ISSUER_SUB,
    aud: PRODUCT,
    sub: LICENSE_SUB,
    jti: "doc_01JB7S3T5V",
    mod: "live",
    cnf: { jkt: keys.instance.kid },
    iat: NOW,
    nbf: NOW - 300,
    exp: NOW + 30 * DAY,
    grace: 14 * DAY,
    cte: NOW + 365 * DAY,
    plan: "plan_01JB7P9Z3D",
    cus: "cus_01JB7R0F1Q",
    features: ["audit", "sso"],
    limits: { seats: 25, servers: 3 },
    term: { kind: "subscription", interval: "P1M" },
    src: "https://licenses.example.com",
  };
  const signedCertificate = await signCertificate(certificate, rootLive.privateKey);
  const signedLicense = await signLicense(license, keys.issuer.privateKey);
  const graceUntil = license.exp + license.grace;
  const signCertificateWith = (overrides: Partial<CertificateClaims>, root: VectorKey = rootLive) =>
    signCertificate({ ...certificate, ...overrides }, root.privateKey);
  const signLicenseWith = (overrides: Partial<LicenseClaims>) =>
    signLicense({ ...license, ...overrides }, keys.issuer.privateKey);
  const licensePayload = (overrides: Record<string, unknown> = {}) => JSON.stringify({ ...license, ...overrides });
  const signRawLicense = (payload: string, header: Record<string, unknown> = {}) =>
    signJwsText(headerOf(LICENSE_TYP, ISSUER_SUB, header), payload, keys.issuer.privateKey);
  const signRawLeaf = (typ: string, claims: Record<string, unknown>) =>
    signJwsText(headerOf(typ, ISSUER_SUB), JSON.stringify(claims), keys.issuer.privateKey);

  return {
    keys,
    rootLive,
    certificate,
    license,
    signedCertificate,
    signedLicense,
    validBundle: licenseBundle(signedCertificate, signedLicense),
    graceUntil,
    entitled: { features: license.features, limits: license.limits, graceUntil, warnings: [] as string[] },
    signCertificateWith,
    signLicenseWith,
    licensePayload,
    signRawLicense,
    signRawLeaf,
    withLicense: async (overrides: Partial<LicenseClaims>) =>
      licenseBundle(signedCertificate, await signLicenseWith(overrides)),
    withCertificate: async (overrides: Partial<CertificateClaims>, root: VectorKey = rootLive) =>
      licenseBundle(await signCertificateWith(overrides, root), signedLicense),
    withRawLicense: async (payload: string, header: Record<string, unknown> = {}) =>
      rawBundle(signedCertificate, await signRawLicense(payload, header)),
    revocation: (signer: VectorKey, overrides: Partial<RevocationClaims> = {}): RevocationClaims => ({
      iss: signer.kid,
      aud: PRODUCT,
      mod: "live",
      iat: NOW,
      seq: 1,
      revoked: [{ kid: ISSUER_SUB, at: NOW }],
      ...overrides,
    }),
    input: (bundle: string, overrides: Partial<BundleInput> = {}): BundleInput => ({
      bundle,
      product: PRODUCT,
      roots: [rootLive.encoded],
      instance: keys.instance.kid,
      now: NOW,
      state: EMPTY_STATE,
      leafTyp: LICENSE_TYP,
      revokedIssuers: [],
      ...overrides,
    }),
  };
}
