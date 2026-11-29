import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { isId, isJsonObject } from "./grammar.ts";
import { type JsonObject, parseJson, utf8Length } from "./json.ts";
import { SIGNATURE_BYTES, signEd25519, verifyEd25519 } from "./keys.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { FormatError } from "./verifier-errors.ts";

export const JWS_ALG = "EdDSA";

export type SignMessage = (message: Uint8Array) => Promise<Uint8Array>;
export type SigningKey = CryptoKey | SignMessage;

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
  const signature = decodeBase64url(encodedSignature);
  if (signature.length !== SIGNATURE_BYTES) {
    throw new FormatError("malformed");
  }
  return {
    header: { alg: JWS_ALG, typ, kid: header.kid },
    payload,
    signingInput: `${encodedHeader}.${encodedPayload}`,
    signature,
  };
}

export async function verifyCompactJws<Typ extends string>(
  token: string,
  typ: Typ,
  publicKey: Uint8Array,
): Promise<CompactJws<Typ>> {
  const jws = parseCompactJws(token, typ);
  if (!(await verifyEd25519(publicKey, jws.signature, utf8(jws.signingInput)))) {
    throw new FormatError("bad_signature");
  }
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
  const message = utf8(signingInput);
  const signature =
    typeof privateKey === "function" ? await privateKey(message) : await signEd25519(privateKey, message);
  const token = `${signingInput}.${encodeBase64url(signature)}`;
  if (utf8Length(token) > FORMAT_LIMITS.jwsBytes) {
    throw new FormatError("too_large");
  }
  return token;
}
