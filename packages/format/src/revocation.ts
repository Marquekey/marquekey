import { fail, readId, readInteger, readMode, readObject, readString, readThumbprint } from "./claims.ts";
import { resolveVerifierConfig } from "./config.ts";
import { utf8 } from "./encoding.ts";
import { type DocumentMode, ISSUER_ID, REVOCATION_TYP, REVOKED_KID_MAX_BYTES } from "./grammar.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { parseCompactJws, type SigningKey, signAndReread } from "./jws.ts";
import { verifyEd25519 } from "./keys.ts";
import { FORMAT_LIMITS } from "./limits.ts";

export interface RevokedIssuer {
  kid: string;
  at: number;
}

export interface RevocationClaims {
  iss: string;
  aud: string;
  mod: DocumentMode;
  iat: number;
  seq: number;
  revoked: RevokedIssuer[];
}

export interface RevocationVerifierConfig {
  product: string;
  roots: readonly string[];
}

function readRevokedIssuer(value: JsonValue): RevokedIssuer {
  const entry = readObject(value);
  const kid = readString(entry.kid, REVOKED_KID_MAX_BYTES);
  return { kid: ISSUER_ID.test(kid) ? kid : fail(), at: readInteger(entry.at) };
}

export async function verifyRevocation(token: string, config: RevocationVerifierConfig): Promise<RevocationClaims> {
  const { product, roots } = await resolveVerifierConfig({ product: config.product, roots: config.roots });
  const { header, payload, signature, signingInput } = parseCompactJws(token, REVOCATION_TYP);
  const root = roots.find((candidate) => candidate.kid === header.kid) ?? fail("unknown_root");
  if (!(await verifyEd25519(root.publicKey, signature, utf8(signingInput)))) {
    fail("bad_signature");
  }
  return readRevocationClaims(payload, { root, product });
}

function readRevocationClaims(
  payload: JsonObject,
  expect?: { root: { kid: string; mode: DocumentMode }; product: string },
): RevocationClaims {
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
  const iat = readInteger(payload.iat);
  const seq = readInteger(payload.seq);
  if (!Array.isArray(payload.revoked)) {
    fail();
  }
  if (payload.revoked.length > FORMAT_LIMITS.revocationEntries) {
    fail("too_large");
  }
  const revoked = payload.revoked.map(readRevokedIssuer);
  return { iss, aud, mod, iat, seq, revoked };
}

export async function signRevocation(claims: RevocationClaims, rootPrivateKey: SigningKey): Promise<string> {
  const document = { typ: REVOCATION_TYP, kid: claims.iss, payload: { ...claims } };
  return (await signAndReread(document, rootPrivateKey, (payload) => readRevocationClaims(payload))).token;
}
