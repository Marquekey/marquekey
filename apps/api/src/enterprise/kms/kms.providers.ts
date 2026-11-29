import { createHash } from "node:crypto";
import type { KmsProvider } from "@marquekey/db/enterprise/kms";
import { COMPOSITE_BYTES, type CompositeSignatureParts } from "@marquekey/format/sign";
import { z } from "zod";
import type { Deps } from "../../infra/context.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { type Pkcs11Algorithm, Pkcs11Failure, pkcs11Call } from "../../infra/runtime/pkcs11.ts";
import { readSettings } from "../../infra/settings.ts";

export type SupportedProvider = Extract<KmsProvider, "gcp_kms" | "pkcs11">;

export const SUPPORTED_PROVIDERS = ["gcp_kms", "pkcs11"] as const satisfies SupportedProvider[];

const GCP_REF = /^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+\/cryptoKeyVersions\/\d+$/;
const GCP_KMS_API = "https://cloudkms.googleapis.com/v1";
const GCP_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GCP_SCOPE = "https://www.googleapis.com/auth/cloudkms";
const GCP_MLDSA = ["PQ_SIGN_ML_DSA_65", "PQ_SIGN_ML_DSA_65_EXTERNAL_MU"];
const GCP_ED25519 = "EC_SIGN_ED25519";
const GCP_ED25519_DATA_MAX = 65_536;
const GCP_TOKEN_SECONDS = 3_600;
const GCP_TOKEN_MARGIN_MS = 60_000;
const ED25519_SPKI_PREFIX = "302a300506032b6570032100";
const ED25519_KEY_BYTES = 32;
const MLDSA_KEY_BYTES = COMPOSITE_BYTES.publicKey - ED25519_KEY_BYTES;
const MU_BYTES = 64;
const EMPTY_CONTEXT = Uint8Array.of(0, 0);

export const KMS_MESSAGE_LIMITS: Record<SupportedProvider, number | null> = {
  gcp_kms: GCP_ED25519_DATA_MAX,
  pkcs11: null,
};

export const CREDENTIAL_SCHEMAS = {
  gcp_kms: z.strictObject({ clientEmail: z.email(), privateKey: z.string().min(1) }),
  pkcs11: z.strictObject({ label: z.string().min(1), pin: z.string().min(1) }),
} as const;

export class KmsProviderFailure extends Error {}
export class KmsKeyWrongAlgorithm extends Error {}
export class KmsInvalidReference extends Error {}

export interface KmsKeyDescription {
  mldsaKeyRef: string;
  ed25519KeyRef: string;
  publicKey: string;
}

export interface KmsAdapter {
  messageLimit: number | null;
  describe(): Promise<KmsKeyDescription>;
  sign(message: Uint8Array, publicKey: string): Promise<CompositeSignatureParts>;
}

export interface KmsTarget {
  provider: SupportedProvider;
  mldsaKeyRef: string;
  ed25519KeyRef: string;
  credentials: unknown;
}

interface KmsHalf {
  keyRef: string;
  describe(): Promise<Uint8Array>;
  sign(message: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array>;
}

const gcpTokens = new Map<string, { token: Promise<string>; until: number }>();

export interface KmsContext {
  deps: Pick<Deps, "outbound" | "now" | "config">;
  allowPrivate: boolean;
  timeoutMs: number;
}

export async function kmsContext(deps: Deps, db: Deps["db"]): Promise<KmsContext> {
  const settings = await readSettings(db, ["kms.allowPrivateAddresses", "outbound.timeoutSeconds"]);
  return {
    deps,
    allowPrivate: settings["kms.allowPrivateAddresses"],
    timeoutMs: settings["outbound.timeoutSeconds"] * 1_000,
  };
}

async function jsonOf(
  context: KmsContext,
  url: string,
  init: { method?: string; headers: HeadersInit; body?: string },
) {
  const { allowPrivate, timeoutMs } = context;
  let response: Response;
  try {
    response = await context.deps.outbound.fetch(url, {
      ...init,
      allowPrivate,
      allowHttp: allowPrivate,
      maxRedirects: 0,
      timeoutMs,
    });
  } catch (error) {
    if (error instanceof OutboundError) {
      throw new KmsProviderFailure(error.code);
    }
    throw error;
  }
  if (!response.ok) {
    throw new KmsProviderFailure(`status ${response.status}`);
  }
  return (await response.json().catch(() => null)) as unknown;
}

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new KmsProviderFailure("unexpected answer");
  }
  return result.data;
}

const base64url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

function shake256(parts: readonly Uint8Array[]): Uint8Array {
  const hash = createHash("shake256", { outputLength: MU_BYTES });
  for (const part of parts) {
    hash.update(part);
  }
  return new Uint8Array(hash.digest());
}

export function externalMu(mldsaPublicKey: Uint8Array, message: Uint8Array): Uint8Array {
  return shake256([shake256([mldsaPublicKey]), EMPTY_CONTEXT, message]);
}

async function newGcpToken(context: KmsContext, credentials: z.infer<typeof CREDENTIAL_SCHEMAS.gcp_kms>) {
  const seconds = Math.floor(context.deps.now().getTime() / 1_000);
  const claims = {
    iss: credentials.clientEmail,
    scope: GCP_SCOPE,
    aud: GCP_TOKEN_URL,
    iat: seconds,
    exp: seconds + GCP_TOKEN_SECONDS,
  };
  const input = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify(claims))}`;
  const der = credentials.privateKey.replace(/-----[A-Z ]+-----|\s/g, "");
  const key = await crypto.subtle
    .importKey("pkcs8", Buffer.from(der, "base64"), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"])
    .catch(() => {
      throw new KmsProviderFailure("the private key of the service account cannot be read");
    });
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, Buffer.from(input));
  const answer = await jsonOf(context, GCP_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${input}.${base64url(new Uint8Array(signature))}`,
    }).toString(),
  });
  return parsed(z.object({ access_token: z.string() }), answer).access_token;
}

function gcpToken(context: KmsContext, credentials: z.infer<typeof CREDENTIAL_SCHEMAS.gcp_kms>) {
  const now = context.deps.now().getTime();
  const cacheKey = createHash("sha256").update(JSON.stringify(credentials)).digest("hex");
  const known = gcpTokens.get(cacheKey);
  if (known && known.until > now) {
    return known.token;
  }
  const token = newGcpToken(context, credentials);
  gcpTokens.set(cacheKey, { token, until: now + GCP_TOKEN_SECONDS * 1_000 - GCP_TOKEN_MARGIN_MS });
  token.catch(() => gcpTokens.get(cacheKey)?.token === token && gcpTokens.delete(cacheKey));
  return token;
}

const gcpVersion = z.object({ algorithm: z.string() });
const gcpPemKey = z.object({ algorithm: z.string(), pem: z.string() });
const gcpRawKey = z.object({ algorithm: z.string(), publicKey: z.object({ data: z.string() }) });
const gcpSignature = z.object({ signature: z.string() });

function gcpHalves(
  context: KmsContext,
  refs: { mldsaKeyRef: string; ed25519KeyRef: string },
  credentials: z.infer<typeof CREDENTIAL_SCHEMAS.gcp_kms>,
): [KmsHalf, KmsHalf] {
  for (const keyRef of [refs.mldsaKeyRef, refs.ed25519KeyRef]) {
    if (!GCP_REF.test(keyRef)) {
      throw new KmsInvalidReference(keyRef);
    }
  }
  const headers = async () => ({
    authorization: `Bearer ${await gcpToken(context, credentials)}`,
    "content-type": "application/json",
  });
  const algorithmOf = async (keyRef: string) =>
    parsed(gcpVersion, await jsonOf(context, `${GCP_KMS_API}/${keyRef}`, { headers: await headers() })).algorithm;
  const signed = async (keyRef: string, body: unknown) => {
    const answer = await jsonOf(context, `${GCP_KMS_API}/${keyRef}:asymmetricSign`, {
      method: "POST",
      headers: await headers(),
      body: JSON.stringify(body),
    });
    return new Uint8Array(Buffer.from(parsed(gcpSignature, answer).signature, "base64"));
  };
  const mldsa: KmsHalf = {
    keyRef: refs.mldsaKeyRef,
    describe: async () => {
      if (!GCP_MLDSA.includes(await algorithmOf(refs.mldsaKeyRef))) {
        throw new KmsKeyWrongAlgorithm(refs.mldsaKeyRef);
      }
      const answer = await jsonOf(context, `${GCP_KMS_API}/${refs.mldsaKeyRef}/publicKey?publicKeyFormat=NIST_PQC`, {
        headers: await headers(),
      });
      const { algorithm, publicKey } = parsed(gcpRawKey, answer);
      const raw = new Uint8Array(Buffer.from(publicKey.data, "base64"));
      if (!GCP_MLDSA.includes(algorithm) || raw.length !== MLDSA_KEY_BYTES) {
        throw new KmsKeyWrongAlgorithm(refs.mldsaKeyRef);
      }
      return raw;
    },
    sign: (message, publicKey) =>
      signed(refs.mldsaKeyRef, {
        digest: { externalMu: Buffer.from(externalMu(publicKey, message)).toString("base64") },
      }),
  };
  const ed25519: KmsHalf = {
    keyRef: refs.ed25519KeyRef,
    describe: async () => {
      if ((await algorithmOf(refs.ed25519KeyRef)) !== GCP_ED25519) {
        throw new KmsKeyWrongAlgorithm(refs.ed25519KeyRef);
      }
      const answer = await jsonOf(context, `${GCP_KMS_API}/${refs.ed25519KeyRef}/publicKey`, {
        headers: await headers(),
      });
      const { algorithm, pem } = parsed(gcpPemKey, answer);
      const spki = Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
      const isEd25519 = spki.length === ED25519_KEY_BYTES + 12 && spki.toString("hex").startsWith(ED25519_SPKI_PREFIX);
      if (algorithm !== GCP_ED25519 || !isEd25519) {
        throw new KmsKeyWrongAlgorithm(refs.ed25519KeyRef);
      }
      return new Uint8Array(spki.subarray(12));
    },
    sign: (message) => signed(refs.ed25519KeyRef, { data: Buffer.from(message).toString("base64") }),
  };
  return [mldsa, ed25519];
}

function pkcs11Halves(
  context: KmsContext,
  refs: { mldsaKeyRef: string; ed25519KeyRef: string },
  credentials: z.infer<typeof CREDENTIAL_SCHEMAS.pkcs11>,
): [KmsHalf, KmsHalf] {
  const modulePath = context.deps.config.MARQUEKEY_PKCS11_MODULE;
  const call = async (request: Parameters<typeof pkcs11Call>[0]) => {
    if (!modulePath) {
      throw new KmsProviderFailure("this server has no PKCS#11 module");
    }
    return pkcs11Call(request, context.timeoutMs).catch((error: unknown) => {
      throw error instanceof Pkcs11Failure ? new KmsProviderFailure(error.message) : error;
    });
  };
  const half = (keyRef: string, algorithm: Pkcs11Algorithm): KmsHalf => {
    const target = {
      modulePath: modulePath ?? "",
      tokenLabel: credentials.label,
      pin: credentials.pin,
      keyLabel: keyRef,
    };
    return {
      keyRef,
      describe: async () => {
        const publicKey = await call({ op: "publicKey", algorithm, target });
        if (!publicKey) {
          throw new KmsKeyWrongAlgorithm(keyRef);
        }
        return publicKey;
      },
      sign: async (message) => {
        const signature = await call({ op: "sign", algorithm, target, message });
        if (!signature) {
          throw new KmsProviderFailure("empty signature");
        }
        return signature;
      },
    };
  };
  return [half(refs.mldsaKeyRef, "mldsa65"), half(refs.ed25519KeyRef, "ed25519")];
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

function pairAdapter([mldsa, ed25519]: [KmsHalf, KmsHalf], messageLimit: number | null): KmsAdapter {
  return {
    messageLimit,
    describe: async () => {
      const [mldsaKey, ed25519Key] = await Promise.all([mldsa.describe(), ed25519.describe()]);
      if (mldsaKey.length !== MLDSA_KEY_BYTES) {
        throw new KmsKeyWrongAlgorithm(mldsa.keyRef);
      }
      if (ed25519Key.length !== ED25519_KEY_BYTES) {
        throw new KmsKeyWrongAlgorithm(ed25519.keyRef);
      }
      return {
        mldsaKeyRef: mldsa.keyRef,
        ed25519KeyRef: ed25519.keyRef,
        publicKey: base64url(concat(mldsaKey, ed25519Key)),
      };
    },
    sign: async (message, publicKey) => {
      const keys = new Uint8Array(Buffer.from(publicKey, "base64url"));
      const [mldsaSignature, ed25519Signature] = await Promise.all([
        mldsa.sign(message, keys.subarray(0, MLDSA_KEY_BYTES)),
        ed25519.sign(message, keys.subarray(MLDSA_KEY_BYTES)),
      ]);
      return { mldsa: mldsaSignature, ed25519: ed25519Signature };
    },
  };
}

export function kmsAdapter(context: KmsContext, target: KmsTarget): KmsAdapter {
  const { provider, credentials } = target;
  const refs = { mldsaKeyRef: target.mldsaKeyRef, ed25519KeyRef: target.ed25519KeyRef };
  if (provider === "gcp_kms") {
    return pairAdapter(
      gcpHalves(context, refs, CREDENTIAL_SCHEMAS.gcp_kms.parse(credentials)),
      KMS_MESSAGE_LIMITS[provider],
    );
  }
  return pairAdapter(
    pkcs11Halves(context, refs, CREDENTIAL_SCHEMAS.pkcs11.parse(credentials)),
    KMS_MESSAGE_LIMITS[provider],
  );
}
