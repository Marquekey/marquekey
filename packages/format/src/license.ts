import type { VerifiedCertificate } from "./certificate.ts";
import {
  fail,
  readDates,
  readFeature,
  readId,
  readInteger,
  readLimits,
  readObject,
  readOptionalInto,
  readString,
  readThumbprint,
  readUniqueList,
} from "./claims.ts";
import {
  ANY_FEATURE,
  CUSTOMER_NAME_MAX_BYTES,
  type DocumentMode,
  INSTANCE_TARGET_ANCHOR,
  LICENSE_TYP,
  metaDepthOf,
  type Term,
  termOf,
} from "./grammar.ts";
import { type JsonObject, type JsonValue, rawBytesOf, withPlainNumbers } from "./json.ts";
import { type SigningKey, signAndReread } from "./jws.ts";
import {
  checkLeafDates,
  type LeafCommonClaims,
  type LeafContext,
  readLeafCommonClaims,
  verifyLeafEnvelope,
} from "./leaf.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { isSourceUrl } from "./src-url.ts";
import { type DocumentMemory, type DocumentStatus, evaluateDocumentState } from "./state.ts";
import { FormatError, type VerifierWarning } from "./verifier-errors.ts";

export interface LicenseClaims {
  iss: string;
  aud: string;
  sub: string;
  jti: string;
  mod: DocumentMode;
  cnf: { jkt: string };
  iat: number;
  nbf: number;
  exp: number;
  grace: number;
  cte?: number;
  plan: string;
  cus: string;
  cus_name?: string;
  features: string[];
  limits: Record<string, number>;
  term: Term;
  src: string;
  meta?: JsonObject;
  msv?: number;
  req?: string;
}

export type LicenseInput = Omit<LicenseClaims, "term"> & { term?: Term };

export interface VerifiedLicense {
  claims: LicenseClaims;
  warnings: VerifierWarning[];
}

export interface LicenseStatus extends DocumentStatus {
  features: string[];
  limits: Record<string, number>;
}

function readTerm(value: JsonValue | undefined): Term {
  const { kind, interval } = readObject(value);
  if (typeof kind !== "string" || (interval !== undefined && typeof interval !== "string")) {
    fail();
  }
  return termOf(kind, interval);
}

function isLicenseSource(src: string): boolean {
  return isSourceUrl(src) && !`${src}/`.includes(INSTANCE_TARGET_ANCHOR);
}

function isMetaTooLarge(meta: JsonObject | undefined): boolean {
  return (
    meta !== undefined && (rawBytesOf(meta) > FORMAT_LIMITS.metaBytes || metaDepthOf(meta) > FORMAT_LIMITS.metaDepth)
  );
}

function readLicenseClaims(payload: JsonObject, common: LeafCommonClaims): LicenseClaims {
  const claims: LicenseClaims = {
    ...common,
    sub: readId(payload.sub),
    jti: readId(payload.jti),
    cnf: { jkt: readThumbprint(readObject(payload.cnf).jkt) },
    ...readDates(payload),
    grace: readInteger(payload.grace),
    plan: readId(payload.plan),
    cus: readId(payload.cus),
    features: readUniqueList(payload.features, FORMAT_LIMITS.features, readFeature),
    limits: readLimits(payload.limits),
    term: { kind: "fixed" },
    src: typeof payload.src === "string" ? payload.src : fail(),
  };
  readOptionalInto(claims, payload, "term", readTerm);
  readOptionalInto(claims, payload, "cte", readInteger);
  readOptionalInto(claims, payload, "cus_name", (value) => readString(value, CUSTOMER_NAME_MAX_BYTES));
  readOptionalInto(claims, payload, "meta", readObject);
  readOptionalInto(claims, payload, "msv", (value) => readInteger(value) || fail());
  readOptionalInto(claims, payload, "req", readThumbprint);
  return claims.msv !== undefined && claims.meta === undefined ? fail() : claims;
}

export async function verifyLicense(
  token: string,
  certificate: VerifiedCertificate,
  context: LeafContext,
): Promise<VerifiedLicense> {
  const { config, recentReqs } = context;
  const issuer = certificate.claims;
  const { payload, common } = await verifyLeafEnvelope(token, LICENSE_TYP, certificate, config);
  const claims = readLicenseClaims(payload, common);
  const { exp, cte, features, limits } = claims;
  const ceiling = new Set(issuer.features);
  const exceedsFeatures = !ceiling.has(ANY_FEATURE) && features.some((feature) => !ceiling.has(feature));
  const exceedsLimits = Object.entries(issuer.limits).some(
    ([key, max]) => !Object.hasOwn(limits, key) || (limits[key] ?? 0) > max,
  );
  if (exceedsFeatures || exceedsLimits || (cte !== undefined && exp > cte)) {
    fail("issuer_ceiling_exceeded");
  }
  const warnings = checkLeafDates(claims, issuer, context);
  if (config.instance !== undefined && claims.cnf.jkt !== config.instance) {
    fail("instance_mismatch");
  }
  if (recentReqs !== undefined && claims.req !== undefined && !recentReqs.includes(claims.req)) {
    throw new FormatError("instance_mismatch", "request_mismatch");
  }
  if (!isLicenseSource(claims.src)) {
    fail("invalid_src");
  }
  if (isMetaTooLarge(claims.meta)) {
    fail("too_large");
  }
  const meta = claims.meta === undefined ? {} : { meta: withPlainNumbers(claims.meta) as JsonObject };
  return { claims: { ...claims, ...meta }, warnings };
}

export async function signLicense(claims: LicenseInput, issuerPrivateKey: SigningKey): Promise<string> {
  const document = { typ: LICENSE_TYP, kid: claims.iss, payload: { ...claims } };
  const { token, claims: signed } = await signAndReread(document, issuerPrivateKey, (payload) =>
    readLicenseClaims(payload, readLeafCommonClaims(payload)),
  );
  if (!isLicenseSource(signed.src)) {
    fail("invalid_src");
  }
  return isMetaTooLarge(signed.meta) ? fail("too_large") : token;
}

export function evaluateLicense(input: {
  certificate: VerifiedCertificate;
  license: VerifiedLicense;
  revokedIssuers: ReadonlySet<string>;
  memory: DocumentMemory;
  now: number;
}): LicenseStatus {
  const { certificate, license, ...context } = input;
  const status = evaluateDocumentState({ document: license.claims, issuer: certificate.claims, ...context });
  const isRevoked = status.state.result === "expired" && status.state.reason === "issuer_revoked";
  return {
    ...status,
    features: isRevoked ? [] : license.claims.features,
    limits: isRevoked ? {} : license.claims.limits,
  };
}
