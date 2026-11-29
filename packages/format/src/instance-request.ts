import { CLOCK_TOLERANCE_SECONDS, currentTime, fail } from "./claims.ts";
import { type SigningKey, sign, verify } from "./composite.ts";
import { encodeBase64url, utf8 } from "./encoding.ts";
import {
  BASE64URL_16_BYTES,
  BASE64URL_32_BYTES,
  BASE64URL_COMPOSITE_SIGNATURE,
  CANON_VERSION,
  DECIMAL,
  INSTANCE_HEADERS,
  INSTANCE_TARGET_ANCHOR,
  isCounter,
  isId,
  METHOD,
  UNSIGNED_INSTANCE_ROUTES,
} from "./grammar.ts";
import { type CompositeJwk, publicKeyFromJwk, thumbprint } from "./keys.ts";
import { nonceOf, RequestError } from "./request-support.ts";

export type InstanceRequestHeaders = Record<(typeof INSTANCE_HEADERS)[keyof typeof INSTANCE_HEADERS], string>;

type HeaderSource = Headers | Readonly<Record<string, string | undefined>>;

interface RequestParts {
  method: string;
  url: string;
  body?: string | Uint8Array;
}

export interface SignInstanceRequestInput extends RequestParts {
  license: string;
  epoch: number;
  jwk: CompositeJwk;
  privateKey: SigningKey;
  now?: number;
  nonce?: string;
}

export interface VerifyInstanceRequestInput extends RequestParts {
  headers: HeaderSource;
  jwk: CompositeJwk;
  now?: number;
}

export interface SignedInstanceHeaders {
  license: string;
  jkt: string;
  epoch: number;
  timestamp: number;
  nonce: string;
  signature: string;
}

export type VerifiedInstanceRequest = Omit<SignedInstanceHeaders, "signature"> & { fingerprint: string };

export interface InstanceRequestFingerprintInput extends RequestParts {
  headers: HeaderSource;
}

const INSTANCE_REQUEST_DOMAIN = "instance-request:v1";
const TARGET = /^[\x21-\x7E]+$/;
const UNSIGNED_ROUTES: ReadonlySet<string> = new Set(UNSIGNED_INSTANCE_ROUTES);

interface CanonFields {
  method: string;
  target: string;
  license: string;
  jkt: string;
  epoch: number;
  timestamp: number;
  nonce: string;
  body: Uint8Array;
}

function canonicalMethod(method: string): string {
  const upper = method.replace(/[a-z]/g, (char) => char.toUpperCase());
  return METHOD.test(upper) ? upper : fail();
}

function targetOf(url: string): string {
  const queryStart = url.indexOf("?");
  const path = queryStart === -1 ? url : url.slice(0, queryStart);
  const anchor = path.indexOf(INSTANCE_TARGET_ANCHOR);
  if (anchor === -1 || !TARGET.test(url) || url.includes("#")) {
    fail();
  }
  const target = url.slice(anchor);
  const route = path.slice(anchor + INSTANCE_TARGET_ANCHOR.length).replace(/\/+$/, "");
  return UNSIGNED_ROUTES.has(route) ? fail() : target;
}

function readDecimal(text: string): number {
  const value = Number(text);
  return DECIMAL.test(text) && isCounter(value) ? value : fail();
}

function bodyBytes(body: string | Uint8Array | undefined): Uint8Array {
  return typeof body === "string" ? utf8(body) : (body ?? new Uint8Array());
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function canonOf(fields: CanonFields): Promise<Uint8Array> {
  return utf8(
    [
      CANON_VERSION,
      fields.method,
      fields.target,
      fields.license,
      fields.jkt,
      String(fields.epoch),
      String(fields.timestamp),
      fields.nonce,
      await sha256Hex(fields.body),
    ].join("\n"),
  );
}

async function fingerprintOf(canon: Uint8Array): Promise<string> {
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(canon))));
}

function headerOf(headers: HeaderSource, name: string): string {
  if (headers instanceof Headers) {
    return headers.get(name) ?? fail();
  }
  const lower = name.toLowerCase();
  const values = Object.entries(headers)
    .filter(([key, value]) => key.toLowerCase() === lower && value !== undefined)
    .map(([, value]) => value);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : fail();
}

export async function signInstanceRequest(input: SignInstanceRequestInput): Promise<InstanceRequestHeaders> {
  if (!isId(input.license) || !isCounter(input.epoch)) {
    fail();
  }
  const jkt = await thumbprint(publicKeyFromJwk(input.jwk));
  const timestamp = currentTime(input.now);
  const nonce = nonceOf(input.nonce);
  const canon = await canonOf({
    method: canonicalMethod(input.method),
    target: targetOf(input.url),
    license: input.license,
    jkt,
    epoch: input.epoch,
    timestamp,
    nonce,
    body: bodyBytes(input.body),
  });
  return {
    [INSTANCE_HEADERS.key]: jkt,
    [INSTANCE_HEADERS.license]: input.license,
    [INSTANCE_HEADERS.timestamp]: String(timestamp),
    [INSTANCE_HEADERS.nonce]: nonce,
    [INSTANCE_HEADERS.signature]: await sign(input.privateKey, INSTANCE_REQUEST_DOMAIN, canon),
    [INSTANCE_HEADERS.epoch]: String(input.epoch),
  };
}

export function readInstanceRequestHeaders(headers: HeaderSource): SignedInstanceHeaders {
  const jkt = headerOf(headers, INSTANCE_HEADERS.key);
  const license = headerOf(headers, INSTANCE_HEADERS.license);
  const timestamp = readDecimal(headerOf(headers, INSTANCE_HEADERS.timestamp));
  const nonce = headerOf(headers, INSTANCE_HEADERS.nonce);
  const signature = headerOf(headers, INSTANCE_HEADERS.signature);
  const epoch = readDecimal(headerOf(headers, INSTANCE_HEADERS.epoch));
  if (
    !BASE64URL_32_BYTES.test(jkt) ||
    !isId(license) ||
    !BASE64URL_16_BYTES.test(nonce) ||
    !BASE64URL_COMPOSITE_SIGNATURE.test(signature)
  ) {
    fail();
  }
  return { license, jkt, epoch, timestamp, nonce, signature };
}

export async function verifyInstanceRequest(input: VerifyInstanceRequestInput): Promise<VerifiedInstanceRequest> {
  const now = currentTime(input.now);
  const publicKey = publicKeyFromJwk(input.jwk);
  const { license, jkt, epoch, timestamp, nonce, signature } = readInstanceRequestHeaders(input.headers);
  const method = canonicalMethod(input.method);
  const target = targetOf(input.url);
  if (Math.abs(now - timestamp) > CLOCK_TOLERANCE_SECONDS) {
    throw new RequestError("clock_skew", timestamp);
  }
  if (jkt !== (await thumbprint(publicKey))) {
    fail("bad_signature");
  }
  const canon = await canonOf({ method, target, license, jkt, epoch, timestamp, nonce, body: bodyBytes(input.body) });
  await verify(publicKey, INSTANCE_REQUEST_DOMAIN, canon, signature);
  return { license, jkt, epoch, timestamp, nonce, fingerprint: await fingerprintOf(canon) };
}

export async function instanceRequestFingerprint(input: InstanceRequestFingerprintInput): Promise<string> {
  const { license, jkt, epoch, timestamp, nonce } = readInstanceRequestHeaders(input.headers);
  const method = canonicalMethod(input.method);
  const target = targetOf(input.url);
  return fingerprintOf(
    await canonOf({ method, target, license, jkt, epoch, timestamp, nonce, body: bodyBytes(input.body) }),
  );
}
