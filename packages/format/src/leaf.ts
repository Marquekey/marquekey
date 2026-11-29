import type { CertificateClaims, VerifiedCertificate } from "./certificate.ts";
import { CLOCK_TOLERANCE_SECONDS, fail, isFutureIat, readId, readMode } from "./claims.ts";
import type { ResolvedVerifierConfig } from "./config.ts";
import { utf8 } from "./encoding.ts";
import { type BundleLeafTyp, DEV_DOCUMENT_MAX_LIFETIME_SECONDS, type DocumentMode } from "./grammar.ts";
import type { JsonObject } from "./json.ts";
import { parseCompactJws } from "./jws.ts";
import { verifyEd25519 } from "./keys.ts";
import type { VerifierWarning } from "./verifier-errors.ts";

export interface LeafContext {
  config: ResolvedVerifierConfig;
  now: number;
  installed?: boolean;
  recentReqs?: readonly string[];
}

export interface LeafCommonClaims {
  iss: string;
  aud: string;
  mod: DocumentMode;
}

export function readLeafCommonClaims(payload: JsonObject): LeafCommonClaims {
  return { iss: readId(payload.iss), aud: readId(payload.aud), mod: readMode(payload.mod) };
}

export async function verifyLeafEnvelope(
  token: string,
  typ: BundleLeafTyp,
  certificate: VerifiedCertificate,
  config: ResolvedVerifierConfig,
): Promise<{ payload: JsonObject; common: LeafCommonClaims }> {
  const issuer = certificate.claims;
  const { header, payload, signature, signingInput } = parseCompactJws(token, typ);
  if (!(await verifyEd25519(certificate.publicKey, signature, utf8(signingInput)))) {
    fail("bad_signature");
  }
  const iss = readId(payload.iss);
  if (iss !== header.kid || iss !== issuer.sub) {
    fail();
  }
  const aud = readId(payload.aud);
  if (aud !== issuer.aud || issuer.aud !== config.product) {
    fail("wrong_audience");
  }
  const mod = readMode(payload.mod);
  if (mod !== issuer.mod) {
    fail("mode_mismatch");
  }
  return { payload, common: { iss, aud, mod } };
}

export function checkLeafDates(
  leaf: { mod: DocumentMode; iat: number; nbf: number; exp: number },
  issuer: CertificateClaims,
  context: { now: number; installed?: boolean },
): VerifierWarning[] {
  const { now, installed = false } = context;
  const { mod, iat, nbf, exp } = leaf;
  const isDevTooLong = mod === "dev" && exp - iat > DEV_DOCUMENT_MAX_LIFETIME_SECONDS;
  if (exp - iat > issuer.mdl || exp > issuer.exp || isDevTooLong) {
    fail("issuer_ceiling_exceeded");
  }
  if (!installed && now < nbf - CLOCK_TOLERANCE_SECONDS) {
    fail("not_yet_valid");
  }
  return isFutureIat(iat, now) ? ["clock_skew"] : [];
}
