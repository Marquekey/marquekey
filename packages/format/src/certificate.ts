import {
  CLOCK_TOLERANCE_SECONDS,
  fail,
  isFutureIat,
  readCeilingFeatures,
  readDates,
  readFeature,
  readId,
  readInteger,
  readIssuerId,
  readLimits,
  readMode,
  readObject,
  readOptionalInto,
  readString,
  readThumbprint,
  readUniqueList,
} from "./claims.ts";
import { type ResolvedVerifierConfig, resolveVerifierConfig } from "./config.ts";
import { utf8 } from "./encoding.ts";
import {
  CAPABILITIES_MAX,
  type DocumentMode,
  ISSUER_NAME_MAX_BYTES,
  ISSUER_TYP,
  type IssuerCapability,
} from "./grammar.ts";
import type { JsonObject } from "./json.ts";
import { parseCompactJws, type SigningKey, signAndReread } from "./jws.ts";
import { type Ed25519Jwk, publicKeyFromJwk, publicKeyToJwk, verifyEd25519 } from "./keys.ts";
import type { VerifierWarning } from "./verifier-errors.ts";

export interface CertificateClaims {
  iss: string;
  sub: string;
  aud: string;
  mod: DocumentMode;
  cnf: { jwk: Ed25519Jwk };
  iat: number;
  nbf: number;
  exp: number;
  grace: number;
  cap: string[];
  features: string[];
  limits: Record<string, number>;
  mdl: number;
  mac: number;
  name?: string;
}

export interface VerifiedCertificate {
  claims: CertificateClaims;
  publicKey: Uint8Array;
  warnings: VerifierWarning[];
}

export async function verifyCertificate(
  token: string,
  options: { config: ResolvedVerifierConfig; capability: IssuerCapability; now: number; installed?: boolean },
): Promise<VerifiedCertificate> {
  const { config, capability, now, installed = false } = options;
  const { header, payload, signature, signingInput } = parseCompactJws(token, ISSUER_TYP);
  const root = config.roots.find((candidate) => candidate.kid === header.kid);
  if (root === undefined) {
    const claimedMode = payload.mod;
    const isOtherMode = (claimedMode === "test" || claimedMode === "live") && claimedMode !== config.mode;
    fail(isOtherMode ? "mode_mismatch" : "unknown_root");
  }
  if (!(await verifyEd25519(root.publicKey, signature, utf8(signingInput)))) {
    fail("bad_signature");
  }
  const { claims, publicKey } = readCertificateClaims(payload, { root, product: config.product, capability });
  if (!installed && now < claims.nbf - CLOCK_TOLERANCE_SECONDS) {
    fail("not_yet_valid");
  }
  return { claims, publicKey, warnings: isFutureIat(claims.iat, now) ? ["clock_skew"] : [] };
}

interface CertificateExpectation {
  root: { kid: string; mode: DocumentMode };
  product: string;
  capability: IssuerCapability;
}

function readCertificateClaims(
  payload: JsonObject,
  expect?: CertificateExpectation,
): { claims: CertificateClaims; publicKey: Uint8Array } {
  const iss = readThumbprint(payload.iss);
  if (expect !== undefined && iss !== expect.root.kid) {
    fail();
  }
  const aud = readId(payload.aud);
  if (expect !== undefined && aud !== expect.product) {
    fail("wrong_audience");
  }
  const mod = readMode(payload.mod);
  if (expect !== undefined && mod !== expect.root.mode) {
    fail("mode_mismatch");
  }
  const sub = readIssuerId(payload.sub);
  const publicKey = publicKeyFromJwk(readObject(payload.cnf).jwk);
  const { iat, nbf, exp } = readDates(payload);
  const grace = readInteger(payload.grace);
  const mdl = readInteger(payload.mdl);
  const mac = readInteger(payload.mac);
  const cap = readUniqueList(payload.cap, CAPABILITIES_MAX, readFeature);
  const named: { name?: string } = {};
  readOptionalInto(named, payload, "name", (value) => readString(value, ISSUER_NAME_MAX_BYTES));
  if (expect !== undefined && !cap.includes(expect.capability)) {
    fail("issuer_capability_missing");
  }
  const features = readCeilingFeatures(payload.features);
  const limits = readLimits(payload.limits);
  const claims: CertificateClaims = {
    iss,
    sub,
    aud,
    mod,
    cnf: { jwk: publicKeyToJwk(publicKey) },
    iat,
    nbf,
    exp,
    grace,
    cap,
    features,
    limits,
    mdl,
    mac,
    ...named,
  };
  return { claims, publicKey };
}

export async function signCertificate(claims: CertificateClaims, rootPrivateKey: SigningKey): Promise<string> {
  const document = { typ: ISSUER_TYP, kid: claims.iss, payload: { ...claims } };
  return (await signAndReread(document, rootPrivateKey, (payload) => readCertificateClaims(payload))).token;
}

export async function verifyIssuerCertificate(
  token: string,
  options: { product: string; roots: readonly string[]; now: number },
): Promise<CertificateClaims> {
  const config = await resolveVerifierConfig({ product: options.product, roots: [...options.roots] });
  const verified = await verifyCertificate(token, {
    config,
    capability: "license.issue",
    now: options.now,
    installed: true,
  });
  return verified.claims;
}
