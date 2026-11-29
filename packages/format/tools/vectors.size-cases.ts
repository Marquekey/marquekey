import { COMPOSITE_LENGTHS, type SigningKey } from "../src/composite.ts";
import { encodeBase64url, utf8 } from "../src/encoding.ts";
import {
  CAPABILITIES_MAX,
  CUSTOMER_NAME_MAX_BYTES,
  ISSUER_CAPABILITIES,
  ISSUER_NAME_MAX_BYTES,
  ISSUER_TYP,
  REVOCATION_TYP,
} from "../src/grammar.ts";
import { FORMAT_LIMITS } from "../src/limits.ts";
import {
  bundleVector,
  errorVector,
  headerOf,
  licenseBundle,
  NOW,
  rawBundle,
  signJwsText,
  type VectorContext,
} from "./vectors.context.ts";
import { LICENSE_TYP, type Vector } from "./vectors.model.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PADDING_CLAIM = "x_padding";
const LIMIT_ISSUER_SUB = "size_01JB7Q2M4X8Z3D5F6G7H8J9K0M";

function featureAt(index: number): string {
  return `f${String(index).padStart(3, "0")}`.padEnd(FORMAT_LIMITS.keyBytes, "x");
}

function idAt(prefix: string): string {
  return prefix.padEnd(FORMAT_LIMITS.keyBytes, "0");
}

function issuerIdAt(index: number): string {
  let suffix = "";
  for (let rest = index, digit = 0; digit < 25; digit++, rest = Math.floor(rest / 32)) {
    suffix = `${CROCKFORD[rest % 32]}${suffix}`;
  }
  return `rev_0${suffix}`;
}

function metaAtLimit(): Record<string, string> {
  const meta = { note: "" };
  meta.note = "m".repeat(FORMAT_LIMITS.metaBytes - JSON.stringify(meta).length);
  return meta;
}

async function signPadded(
  typ: string,
  kid: string,
  claims: Record<string, unknown>,
  signer: SigningKey,
  length: number,
): Promise<string> {
  const header = headerOf(typ, kid);
  const payloadLength = length - encodeBase64url(utf8(header)).length - COMPOSITE_LENGTHS.signature - 2;
  if (payloadLength % 4 === 1) {
    throw new Error(`vectors: no ${typ} payload encodes to ${payloadLength} characters`);
  }
  const payloadBytes = Math.floor((payloadLength * 3) / 4);
  const unpadded = JSON.stringify({ ...claims, [PADDING_CLAIM]: "" });
  const payload = JSON.stringify({ ...claims, [PADDING_CLAIM]: "p".repeat(payloadBytes - unpadded.length) });
  const token = await signJwsText(header, payload, signer);
  if (token.length !== length) {
    throw new Error(`vectors: ${typ} is ${token.length} bytes, want ${length}`);
  }
  return token;
}

export async function sizeVectors(context: VectorContext): Promise<Vector[]> {
  const { keys, rootLive, input } = context;
  const features = Array.from({ length: FORMAT_LIMITS.features }, (_, index) => featureAt(index));
  const limits = Object.fromEntries(
    Array.from({ length: FORMAT_LIMITS.limits }, (_, index) => [featureAt(index), Number.MAX_SAFE_INTEGER]),
  );
  const cap = [
    ...ISSUER_CAPABILITIES,
    ...Array.from({ length: CAPABILITIES_MAX - ISSUER_CAPABILITIES.length }, (_, index) => featureAt(index)),
  ];
  const certificate = await signPadded(
    ISSUER_TYP,
    rootLive.kid,
    { ...context.certificate, sub: LIMIT_ISSUER_SUB, cap, features, limits, name: "n".repeat(ISSUER_NAME_MAX_BYTES) },
    rootLive.privateKey,
    FORMAT_LIMITS.jwsBytes,
  );
  const license = {
    ...context.license,
    iss: LIMIT_ISSUER_SUB,
    sub: idAt("lic_"),
    jti: idAt("doc_"),
    plan: idAt("plan_"),
    cus: idAt("cus_"),
    cus_name: "c".repeat(CUSTOMER_NAME_MAX_BYTES),
    features,
    limits,
    meta: metaAtLimit(),
    msv: Number.MAX_SAFE_INTEGER,
  };
  const signLeaf = (length: number) =>
    signPadded(LICENSE_TYP, LIMIT_ISSUER_SUB, license, keys.issuer.privateKey, length);
  const revocation = context.revocation(rootLive, {
    revoked: Array.from({ length: FORMAT_LIMITS.revocationEntries }, (_, index) => ({
      kid: issuerIdAt(index),
      at: NOW,
    })),
  });
  const signRevocation = (length: number) =>
    signPadded(REVOCATION_TYP, rootLive.kid, { ...revocation }, rootLive.privateKey, length);
  const recipe = `Every claim at its limit and an unknown ${PADDING_CLAIM} claim that brings each JWS to the byte count named`;
  return [
    bundleVector(
      "valid/every-field-at-limit",
      `Certificate, license and revocation list with every field at its limit, each JWS exactly ${FORMAT_LIMITS.jwsBytes} bytes`,
      input(
        licenseBundle(
          certificate,
          await signLeaf(FORMAT_LIMITS.jwsBytes),
          await signRevocation(FORMAT_LIMITS.jwsBytes),
        ),
      ),
      {
        result: "valid",
        features,
        limits,
        graceUntil: license.exp + license.grace,
        warnings: [],
      },
      { fabricated: true, recipe },
    ),
    {
      ...errorVector(
        "errors/jws-one-byte-over",
        "The certificate of valid/every-field-at-limit and its license with one more byte, a JWS of 98305 bytes",
        input(rawBundle(certificate, await signLeaf(FORMAT_LIMITS.jwsBytes + 1))),
        "too_large",
      ),
      fabricated: true,
      recipe: `${recipe}; the license carries one more byte of padding`,
    },
  ];
}
