import { createHash } from "node:crypto";
import type { KmsProvider } from "@marquekey/db/enterprise/kms";
import { z } from "zod";
import type { Deps } from "../../infra/context.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { Pkcs11Failure, pkcs11Call } from "../../infra/runtime/pkcs11.ts";
import { readSettings } from "../../infra/settings.ts";

export type SupportedProvider = Exclude<KmsProvider, "aws_kms">;

export const SUPPORTED_PROVIDERS = ["vault_transit", "gcp_kms", "pkcs11"] as const satisfies SupportedProvider[];

const VAULT_REF = /^([a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*)\/([a-zA-Z0-9_-]+)(?:@([1-9]\d*))?$/;
const GCP_REF = /^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+\/cryptoKeyVersions\/\d+$/;
const GCP_KMS_API = "https://cloudkms.googleapis.com/v1";
const GCP_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GCP_SCOPE = "https://www.googleapis.com/auth/cloudkms";
const GCP_ED25519 = "EC_SIGN_ED25519";
const GCP_TOKEN_SECONDS = 3_600;
const GCP_TOKEN_MARGIN_MS = 60_000;
const VAULT_ED25519 = "ed25519";
const ED25519_SPKI_PREFIX = "302a300506032b6570032100";
const ED25519_KEY_BYTES = 32;

export const CREDENTIAL_SCHEMAS = {
  vault_transit: z.strictObject({
    address: z.url({ protocol: /^https?$/ }),
    token: z.string().min(1),
    namespace: z.string().min(1).optional(),
  }),
  gcp_kms: z.strictObject({ clientEmail: z.email(), privateKey: z.string().min(1) }),
  pkcs11: z.strictObject({ label: z.string().min(1), pin: z.string().min(1) }),
} as const;

export class KmsProviderFailure extends Error {}
export class KmsKeyNotEd25519 extends Error {}
export class KmsInvalidReference extends Error {}

export interface KmsKeyDescription {
  keyRef: string;
  publicKey: string;
}

export interface KmsAdapter {
  describe(): Promise<KmsKeyDescription>;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export interface KmsTarget {
  provider: SupportedProvider;
  keyRef: string;
  credentials: unknown;
}

const gcpTokens = new Map<string, { token: string; until: number }>();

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

const vaultKey = z.object({
  data: z.object({
    type: z.string(),
    latest_version: z.number().int().positive(),
    keys: z.record(z.string(), z.union([z.object({ public_key: z.string() }), z.number()])),
  }),
});
const vaultSignature = z.object({ data: z.object({ signature: z.string() }) });

function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new KmsProviderFailure("unexpected answer");
  }
  return result.data;
}

function vaultAdapter(
  context: KmsContext,
  keyRef: string,
  credentials: z.infer<typeof CREDENTIAL_SCHEMAS.vault_transit>,
) {
  const match = keyRef.match(VAULT_REF);
  const [, mount, name, pinned] = match ?? [];
  if (!mount || !name) {
    throw new KmsInvalidReference(keyRef);
  }
  const headers = {
    "content-type": "application/json",
    "x-vault-token": credentials.token,
    ...(credentials.namespace ? { "x-vault-namespace": credentials.namespace } : {}),
  };
  const base = `${credentials.address.replace(/\/+$/, "")}/v1/${mount}`;
  const adapter: KmsAdapter = {
    describe: async () => {
      const { data } = parsed(vaultKey, await jsonOf(context, `${base}/keys/${name}`, { headers }));
      if (data.type !== VAULT_ED25519) {
        throw new KmsKeyNotEd25519(data.type);
      }
      const version = pinned ?? String(data.latest_version);
      const entry = data.keys[version];
      if (typeof entry !== "object") {
        throw new KmsProviderFailure("no such key version");
      }
      const publicKey = Buffer.from(entry.public_key, "base64").toString("base64url");
      return { keyRef: `${mount}/${name}@${version}`, publicKey };
    },
    sign: async (message) => {
      const answer = await jsonOf(context, `${base}/sign/${name}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          input: Buffer.from(message).toString("base64"),
          ...(pinned ? { key_version: Number(pinned) } : {}),
        }),
      });
      const signature = parsed(vaultSignature, answer).data.signature.split(":").at(-1) ?? "";
      return new Uint8Array(Buffer.from(signature, "base64"));
    },
  };
  return adapter;
}

const base64url = (value: string | Uint8Array) => Buffer.from(value).toString("base64url");

async function gcpToken(context: KmsContext, credentials: z.infer<typeof CREDENTIAL_SCHEMAS.gcp_kms>) {
  const now = context.deps.now().getTime();
  const cacheKey = createHash("sha256").update(JSON.stringify(credentials)).digest("hex");
  const known = gcpTokens.get(cacheKey);
  if (known && known.until > now) {
    return known.token;
  }
  const seconds = Math.floor(now / 1_000);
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
  const { access_token: token } = parsed(z.object({ access_token: z.string() }), answer);
  gcpTokens.set(cacheKey, { token, until: now + GCP_TOKEN_SECONDS * 1_000 - GCP_TOKEN_MARGIN_MS });
  return token;
}

function gcpAdapter(
  context: KmsContext,
  keyRef: string,
  credentials: z.infer<typeof CREDENTIAL_SCHEMAS.gcp_kms>,
): KmsAdapter {
  if (!GCP_REF.test(keyRef)) {
    throw new KmsInvalidReference(keyRef);
  }
  const headers = async () => ({
    authorization: `Bearer ${await gcpToken(context, credentials)}`,
    "content-type": "application/json",
  });
  return {
    describe: async () => {
      const answer = await jsonOf(context, `${GCP_KMS_API}/${keyRef}/publicKey`, { headers: await headers() });
      const { algorithm, pem } = parsed(z.object({ algorithm: z.string(), pem: z.string() }), answer);
      if (algorithm !== GCP_ED25519) {
        throw new KmsKeyNotEd25519(algorithm);
      }
      const spki = Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
      if (spki.length !== ED25519_KEY_BYTES + 12 || !spki.toString("hex").startsWith(ED25519_SPKI_PREFIX)) {
        throw new KmsKeyNotEd25519(algorithm);
      }
      return { keyRef, publicKey: spki.subarray(12).toString("base64url") };
    },
    sign: async (message) => {
      const answer = await jsonOf(context, `${GCP_KMS_API}/${keyRef}:asymmetricSign`, {
        method: "POST",
        headers: await headers(),
        body: JSON.stringify({ data: Buffer.from(message).toString("base64") }),
      });
      const { signature } = parsed(z.object({ signature: z.string() }), answer);
      return new Uint8Array(Buffer.from(signature, "base64"));
    },
  };
}

function pkcs11Adapter(
  context: KmsContext,
  keyRef: string,
  credentials: z.infer<typeof CREDENTIAL_SCHEMAS.pkcs11>,
): KmsAdapter {
  const modulePath = context.deps.config.MARQUEKEY_PKCS11_MODULE;
  const target = {
    modulePath: modulePath ?? "",
    tokenLabel: credentials.label,
    pin: credentials.pin,
    keyLabel: keyRef,
  };
  const call = async (request: Parameters<typeof pkcs11Call>[0]) => {
    if (!modulePath) {
      throw new KmsProviderFailure("this server has no PKCS#11 module");
    }
    return pkcs11Call(request, context.timeoutMs).catch((error: unknown) => {
      throw error instanceof Pkcs11Failure ? new KmsProviderFailure(error.message) : error;
    });
  };
  return {
    describe: async () => {
      const publicKey = await call({ op: "publicKey", target });
      if (!publicKey) {
        throw new KmsKeyNotEd25519(keyRef);
      }
      return { keyRef, publicKey: Buffer.from(publicKey).toString("base64url") };
    },
    sign: async (message) => {
      const signature = await call({ op: "sign", target, message });
      if (!signature) {
        throw new KmsProviderFailure("empty signature");
      }
      return signature;
    },
  };
}

export function kmsAdapter(context: KmsContext, target: KmsTarget): KmsAdapter {
  const { provider, keyRef, credentials } = target;
  if (provider === "vault_transit") {
    return vaultAdapter(context, keyRef, CREDENTIAL_SCHEMAS.vault_transit.parse(credentials));
  }
  if (provider === "gcp_kms") {
    return gcpAdapter(context, keyRef, CREDENTIAL_SCHEMAS.gcp_kms.parse(credentials));
  }
  return pkcs11Adapter(context, keyRef, CREDENTIAL_SCHEMAS.pkcs11.parse(credentials));
}
