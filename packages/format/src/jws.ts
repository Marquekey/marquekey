import { COMPOSITE_ALGORITHM, COMPOSITE_BYTES, COMPOSITE_LENGTHS, type SigningKey, sign, verify } from "./composite.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { isId, isJsonObject } from "./grammar.ts";
import { type JsonObject, parseJson, utf8Length } from "./json.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { FormatError } from "./verifier-errors.ts";

export type { SigningKey };

export const JWS_ALG = COMPOSITE_ALGORITHM;
export const JWS_DOMAIN = "jws:v1";

export interface CompactJws<Typ extends string = string> {
  header: { alg: typeof JWS_ALG; typ: Typ; kid: string };
  payload: JsonObject;
  signingInput: string;
  signature: Uint8Array;
}

function parseJsonObject(part: string): JsonObject {
  const value = parseJson(decodeBase64url(part));
  if (!isJsonObject(value)) {
    throw new FormatError("malformed");
  }
  return value;
}

export function parseCompactJws<Typ extends string>(token: string, typ: Typ): CompactJws<Typ> {
  if (utf8Length(token) > FORMAT_LIMITS.jwsBytes) {
    throw new FormatError("too_large");
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new FormatError("malformed");
  }
  const [encodedHeader = "", encodedPayload = "", encodedSignature = ""] = parts;
  const header = parseJsonObject(encodedHeader);
  if (Object.hasOwn(header, "crit")) {
    throw new FormatError("crit_present");
  }
  if (Object.hasOwn(header, "alg") && header.alg !== JWS_ALG) {
    throw new FormatError("unsupported_alg");
  }
  if (typeof header.typ === "string" && header.typ !== typ) {
    throw new FormatError("typ_mismatch");
  }
  if (Object.keys(header).length !== 3 || header.alg !== JWS_ALG || header.typ !== typ || !isId(header.kid)) {
    throw new FormatError("malformed");
  }
  const payload = parseJsonObject(encodedPayload);
  if (encodedSignature.length !== COMPOSITE_LENGTHS.signature) {
    throw new FormatError("malformed");
  }
  const signature = decodeBase64url(encodedSignature);
  if (signature.length !== COMPOSITE_BYTES.signature) {
    throw new FormatError("malformed");
  }
  return {
    header: { alg: JWS_ALG, typ, kid: header.kid },
    payload,
    signingInput: `${encodedHeader}.${encodedPayload}`,
    signature,
  };
}

export async function verifyJwsSignature(jws: CompactJws, publicKey: Uint8Array): Promise<void> {
  await verify(publicKey, JWS_DOMAIN, utf8(jws.signingInput), jws.signature);
}

export async function verifyCompactJws<Typ extends string>(
  token: string,
  typ: Typ,
  publicKey: Uint8Array,
): Promise<CompactJws<Typ>> {
  const jws = parseCompactJws(token, typ);
  await verifyJwsSignature(jws, publicKey);
  return jws;
}

export async function signAndReread<Claims>(
  document: { typ: string; kid: string; payload: Record<string, unknown> },
  privateKey: SigningKey,
  reread: (payload: JsonObject) => Claims,
): Promise<{ token: string; claims: Claims }> {
  const token = await signCompactJws(document, privateKey);
  return { token, claims: reread(parseCompactJws(token, document.typ).payload) };
}

export async function signCompactJws(
  document: { typ: string; kid: string; payload: Record<string, unknown> },
  privateKey: SigningKey,
): Promise<string> {
  if (!isId(document.kid)) {
    throw new FormatError("malformed");
  }
  const header = { alg: JWS_ALG, typ: document.typ, kid: document.kid };
  const encodedHeader = encodeBase64url(utf8(JSON.stringify(header)));
  const encodedPayload = encodeBase64url(utf8(JSON.stringify(document.payload)));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const token = `${signingInput}.${await sign(privateKey, JWS_DOMAIN, utf8(signingInput))}`;
  if (utf8Length(token) > FORMAT_LIMITS.jwsBytes) {
    throw new FormatError("too_large");
  }
  return token;
}
