import { X509Certificate } from "node:crypto";
import { z } from "zod";
import type { Deps } from "../infra/context.ts";

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGNATURE = { name: "ECDSA", hash: "SHA-256" } as const;
const MAX_NONCE_RETRIES = 3;
const POLL_ATTEMPTS = 30;
const POLL_INTERVAL_MS = 1000;
const encoder = new TextEncoder();

export type AcmeDeps = Pick<Deps, "outbound" | "log"> & { sleep: (ms: number) => Promise<void> };

const DirectorySchema = z.object({
  newNonce: z.url(),
  newAccount: z.url(),
  newOrder: z.url(),
  renewalInfo: z.url().optional(),
});
export type AcmeDirectory = z.infer<typeof DirectorySchema>;

const ProblemSchema = z.object({ type: z.string(), detail: z.string().optional() });

const OrderSchema = z.object({
  status: z.enum(["pending", "ready", "processing", "valid", "invalid"]),
  authorizations: z.array(z.url()),
  finalize: z.url(),
  certificate: z.url().optional(),
  error: ProblemSchema.optional(),
});

const AuthorizationSchema = z.object({
  status: z.enum(["pending", "valid", "invalid", "deactivated", "expired", "revoked"]),
  identifier: z.object({ type: z.string(), value: z.string() }),
  challenges: z.array(
    z.object({ type: z.string(), url: z.url(), token: z.string().optional(), error: ProblemSchema.optional() }),
  ),
});

const RenewalInfoSchema = z.object({
  suggestedWindow: z.object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) }),
});

const JwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string(),
  y: z.string(),
  d: z.string(),
});

export class AcmeProblem extends Error {
  readonly type: string;
  readonly retryAfterSeconds: number | null;

  constructor(message: string, type: string, retryAfterSeconds: number | null) {
    super(message);
    this.type = type;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface AcmeAccount {
  directory: AcmeDirectory;
  keys: CryptoKeyPair;
  url: string | null;
  nonce: string | null;
}

export interface ExternalAccountBinding {
  keyId: string;
  hmacKey: string;
}

export interface Dns01Publisher {
  publishTxt(name: string, value: string): Promise<void>;
  clearTxt(name: string): Promise<void>;
}

function base64url(bytes: ArrayBuffer | Uint8Array | string): string {
  const buffer = typeof bytes === "string" ? encoder.encode(bytes) : new Uint8Array(bytes);
  return Buffer.from(buffer).toString("base64url");
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export async function acmeDirectory(deps: AcmeDeps, url: string): Promise<AcmeDirectory> {
  const response = await deps.outbound.fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`the ACME directory ${url} answered ${response.status}`);
  }
  return DirectorySchema.parse(await readJson(response));
}

export async function generateKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
}

export async function exportAccountKey(keys: CryptoKeyPair): Promise<string> {
  return JSON.stringify(await crypto.subtle.exportKey("jwk", keys.privateKey));
}

export async function importAccountKey(serialized: string): Promise<CryptoKeyPair> {
  const jwk = JwkSchema.parse(JSON.parse(serialized));
  return {
    privateKey: await crypto.subtle.importKey("jwk", jwk, ECDSA, true, ["sign"]),
    publicKey: await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, ECDSA, true, [
      "verify",
    ]),
  };
}

async function publicJwk(keys: CryptoKeyPair) {
  const { crv, kty, x, y } = await crypto.subtle.exportKey("jwk", keys.publicKey);
  return { crv, kty, x, y };
}

export async function keyAuthorization(keys: CryptoKeyPair, token: string): Promise<string> {
  const thumbprint = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(await publicJwk(keys))));
  return `${token}.${base64url(thumbprint)}`;
}

async function acmePost(
  deps: AcmeDeps,
  account: AcmeAccount,
  url: string,
  payload: object | null,
  accept = "application/json",
): Promise<{ response: Response; body: string }> {
  for (let attempt = 0; ; attempt++) {
    const nonce =
      account.nonce ??
      (await deps.outbound.fetch(account.directory.newNonce, { method: "HEAD" })).headers.get("replay-nonce");
    if (!nonce) {
      throw new Error("the certificate authority did not return a nonce");
    }
    account.nonce = null;
    const header = {
      alg: "ES256",
      nonce,
      url,
      ...(account.url ? { kid: account.url } : { jwk: await publicJwk(account.keys) }),
    };
    const encodedHeader = base64url(JSON.stringify(header));
    const encodedPayload = payload === null ? "" : base64url(JSON.stringify(payload));
    const signature = await crypto.subtle.sign(
      SIGNATURE,
      account.keys.privateKey,
      encoder.encode(`${encodedHeader}.${encodedPayload}`),
    );
    const response = await deps.outbound.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/jose+json", accept },
      body: JSON.stringify({ protected: encodedHeader, payload: encodedPayload, signature: base64url(signature) }),
    });
    account.nonce = response.headers.get("replay-nonce");
    const body = await response.text();
    if (response.ok) {
      return { response, body };
    }
    const problem = ProblemSchema.safeParse(JSON.parse(body || "null"));
    const type = problem.success ? problem.data.type.replace("urn:ietf:params:acme:error:", "") : "serverInternal";
    if (type === "badNonce" && attempt < MAX_NONCE_RETRIES) {
      continue;
    }
    const retryAfterSeconds = Number(response.headers.get("retry-after") ?? "");
    throw new AcmeProblem(
      problem.success
        ? `${problem.data.detail ?? type} (${type})`
        : `the certificate authority answered ${response.status}`,
      type,
      Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? retryAfterSeconds : null,
    );
  }
}

async function externalAccountBinding(account: AcmeAccount, eab: ExternalAccountBinding) {
  const protectedHeader = base64url(
    JSON.stringify({ alg: "HS256", kid: eab.keyId, url: account.directory.newAccount }),
  );
  const payload = base64url(JSON.stringify(await publicJwk(account.keys)));
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(eab.hmacKey, "base64url"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${protectedHeader}.${payload}`));
  return { protected: protectedHeader, payload, signature: base64url(signature) };
}

export async function registerAccount(
  deps: AcmeDeps,
  account: AcmeAccount,
  email: string | null,
  eab: ExternalAccountBinding | null,
): Promise<void> {
  const { response } = await acmePost(deps, account, account.directory.newAccount, {
    termsOfServiceAgreed: true,
    ...(email ? { contact: [`mailto:${email}`] } : {}),
    ...(eab ? { externalAccountBinding: await externalAccountBinding(account, eab) } : {}),
  });
  const location = response.headers.get("location");
  if (!location) {
    throw new Error("the certificate authority did not return the URL of the account");
  }
  account.url = location;
}

async function poll<T>(
  deps: AcmeDeps,
  account: AcmeAccount,
  url: string,
  schema: z.ZodType<T>,
  isSettled: (value: T) => boolean,
) {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const value = schema.parse(JSON.parse((await acmePost(deps, account, url, null)).body));
    if (isSettled(value)) {
      return value;
    }
    await deps.sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`the certificate authority did not finish ${url} in time`);
}

async function dns01Value(account: AcmeAccount, token: string): Promise<string> {
  return base64url(await crypto.subtle.digest("SHA-256", encoder.encode(await keyAuthorization(account.keys, token))));
}

async function answerChallenge(
  deps: AcmeDeps,
  account: AcmeAccount,
  authorizationUrl: string,
  dns: Dns01Publisher | null,
): Promise<void> {
  const authorization = AuthorizationSchema.parse(
    JSON.parse((await acmePost(deps, account, authorizationUrl, null)).body),
  );
  if (authorization.status === "valid") {
    return;
  }
  const type = dns ? "dns-01" : "http-01";
  const challenge = authorization.challenges.find((candidate) => candidate.type === type);
  if (!challenge?.token) {
    throw new Error(`the certificate authority offered no ${type} challenge for ${authorization.identifier.value}`);
  }
  const name = `_acme-challenge.${authorization.identifier.value}`;
  try {
    if (dns) {
      await dns.publishTxt(name, await dns01Value(account, challenge.token));
    }
    await acmePost(deps, account, challenge.url, {});
    const settled = await poll(
      deps,
      account,
      authorizationUrl,
      AuthorizationSchema,
      (value) => value.status !== "pending",
    );
    if (settled.status !== "valid") {
      const detail = settled.challenges.find((candidate) => candidate.error)?.error?.detail;
      throw new Error(`the validation of ${settled.identifier.value} failed: ${detail ?? settled.status}`);
    }
  } finally {
    await dns?.clearTxt(name).catch((error: unknown) => {
      deps.log("certificates.dns01.clear_failed", {
        name,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

function der(tag: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const content = Buffer.concat(parts);
  const lengthBytes: number[] = [];
  for (let rest = content.length; rest > 0; rest = Math.floor(rest / 256)) {
    lengthBytes.unshift(rest % 256);
  }
  const length = content.length < 128 ? [content.length] : [0x80 | lengthBytes.length, ...lengthBytes];
  return Uint8Array.from([tag, ...length, ...content]);
}

function derInteger(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start++;
  }
  const trimmed = bytes.slice(start);
  return der(0x02, (trimmed[0] ?? 0) & 0x80 ? Uint8Array.from([0, ...trimmed]) : trimmed);
}

const OID_COMMON_NAME = Uint8Array.from([0x06, 0x03, 0x55, 0x04, 0x03]);
const OID_EXTENSION_REQUEST = Uint8Array.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e]);
const OID_SUBJECT_ALT_NAME = Uint8Array.from([0x06, 0x03, 0x55, 0x1d, 0x11]);
const OID_ECDSA_SHA256 = Uint8Array.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]);
const OID_AUTHORITY_KEY_IDENTIFIER = [0x06, 0x03, 0x55, 0x1d, 0x23];

async function certificateSigningRequest(keys: CryptoKeyPair, name: string): Promise<string> {
  const subject = der(0x30, der(0x31, der(0x30, OID_COMMON_NAME, der(0x0c, encoder.encode(name)))));
  const subjectAltName = der(0x30, der(0x82, encoder.encode(name)));
  const extensions = der(0x30, der(0x30, OID_SUBJECT_ALT_NAME, der(0x04, subjectAltName)));
  const info = der(
    0x30,
    derInteger(Uint8Array.from([0])),
    subject,
    new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)),
    der(0xa0, der(0x30, OID_EXTENSION_REQUEST, der(0x31, extensions))),
  );
  const raw = new Uint8Array(await crypto.subtle.sign(SIGNATURE, keys.privateKey, info));
  const signature = der(0x30, derInteger(raw.slice(0, 32)), derInteger(raw.slice(32)));
  return base64url(der(0x30, info, der(0x30, OID_ECDSA_SHA256), der(0x03, Uint8Array.from([0]), signature)));
}

function readLength(bytes: Uint8Array, at: number): { length: number; start: number } {
  const first = bytes[at] ?? 0;
  if (first < 0x80) {
    return { length: first, start: at + 1 };
  }
  let length = 0;
  for (let index = 1; index <= (first & 0x7f); index++) {
    length = length * 256 + (bytes[at + index] ?? 0);
  }
  return { length, start: at + 1 + (first & 0x7f) };
}

function renewalCertificateId(certificatePem: string): string | null {
  const certificate = new X509Certificate(certificatePem);
  const raw = new Uint8Array(certificate.raw);
  const at = Buffer.from(raw).indexOf(Buffer.from(OID_AUTHORITY_KEY_IDENTIFIER));
  if (at < 0) {
    return null;
  }
  let cursor = at + OID_AUTHORITY_KEY_IDENTIFIER.length;
  if (raw[cursor] === 0x01) {
    cursor = readLength(raw, cursor + 1).start + 1;
  }
  const octets = readLength(raw, cursor + 1);
  const sequence = readLength(raw, octets.start + 1);
  if (raw[sequence.start] !== 0x80) {
    return null;
  }
  const keyIdentifier = readLength(raw, sequence.start + 1);
  const serial = Buffer.from(certificate.serialNumber, "hex");
  const serialBytes = (serial[0] ?? 0) & 0x80 ? Buffer.concat([Buffer.from([0]), serial]) : serial;
  return `${base64url(raw.slice(keyIdentifier.start, keyIdentifier.start + keyIdentifier.length))}.${base64url(serialBytes)}`;
}

export async function renewalWindowStart(
  deps: AcmeDeps,
  directory: AcmeDirectory,
  certificatePem: string,
): Promise<Date | null> {
  const certificateId = renewalCertificateId(certificatePem);
  if (!directory.renewalInfo || !certificateId) {
    return null;
  }
  const response = await deps.outbound.fetch(`${directory.renewalInfo.replace(/\/$/, "")}/${certificateId}`);
  if (!response.ok) {
    return null;
  }
  const info = RenewalInfoSchema.safeParse(await readJson(response));
  return info.success ? new Date(info.data.suggestedWindow.start) : null;
}

async function exportCertificateKey(keys: CryptoKeyPair): Promise<string> {
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", keys.privateKey)).toString("base64");
  return `-----BEGIN PRIVATE KEY-----\n${(pkcs8.match(/.{1,64}/g) ?? []).join("\n")}\n-----END PRIVATE KEY-----\n`;
}

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----\n?/g;

export interface OrderedCertificate {
  chainPem: string;
  leafPem: string;
  keyPem: string;
}

export async function orderCertificate(
  deps: AcmeDeps,
  account: AcmeAccount,
  name: string,
  options: { dns: Dns01Publisher | null; replacing: string | null },
): Promise<OrderedCertificate> {
  const replaces = options.replacing && account.directory.renewalInfo ? renewalCertificateId(options.replacing) : null;
  const created = await acmePost(deps, account, account.directory.newOrder, {
    identifiers: [{ type: "dns", value: name }],
    ...(replaces ? { replaces } : {}),
  });
  const orderUrl = created.response.headers.get("location");
  if (!orderUrl) {
    throw new Error("the certificate authority did not return the URL of the order");
  }
  const order = OrderSchema.parse(JSON.parse(created.body));
  for (const authorizationUrl of order.authorizations) {
    await answerChallenge(deps, account, authorizationUrl, options.dns);
  }
  const keys = await generateKeyPair();
  await acmePost(deps, account, order.finalize, { csr: await certificateSigningRequest(keys, name) });
  const finished = await poll(deps, account, orderUrl, OrderSchema, (value) =>
    ["valid", "invalid"].includes(value.status),
  );
  if (finished.status !== "valid" || !finished.certificate) {
    throw new Error(`the order failed: ${finished.error?.detail ?? finished.status}`);
  }
  const download = await acmePost(deps, account, finished.certificate, null, "application/pem-certificate-chain");
  const blocks = download.body.match(PEM_BLOCK) ?? [];
  const [leafPem] = blocks;
  if (!leafPem) {
    throw new Error("the certificate authority returned no certificate");
  }
  return {
    leafPem,
    chainPem: blocks.map((block) => `${block.trim()}\n`).join(""),
    keyPem: await exportCertificateKey(keys),
  };
}
