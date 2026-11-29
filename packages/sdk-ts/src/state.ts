import {
  COMPOSITE_LENGTHS,
  type CompositeJwk,
  generateSigningKey,
  publicKeyFromJwk,
  publicKeyOf,
  thumbprint,
} from "@marquekey/format/sign";
import type { DocumentMemory, StoredRevocations } from "@marquekey/format/verify";
import { BASE64URL_32_BYTES } from "@marquekey/format/verify";
import type { z } from "zod";
import { serverUrlSchema } from "./config.ts";
import { contracts, memoized } from "./contracts.ts";
import { invalidConfig } from "./errors.ts";

const STATE_VERSION = 1;
export const PENDING_DEACTIVATIONS_MAX = 8;
const SEED = new RegExp(`^[A-Za-z0-9_-]{${COMPOSITE_LENGTHS.seed}}$`);

const savedStateSchema = memoized(() => {
  const { z, serverStatusSchema } = contracts();
  const counterSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
  const base64url32Schema = z.string().regex(BASE64URL_32_BYTES);
  return z.object({
    v: z.literal(STATE_VERSION),
    product: z.string(),
    identity: z.object({ seed: z.string().regex(SEED) }),
    epoch: counterSchema,
    memory: z.object({
      maxIat: counterSchema,
      maxSeenNow: counterSchema.optional(),
      maxIatBySub: z.record(z.string(), counterSchema),
      maxPubByChannelName: z.record(z.string(), counterSchema).optional(),
      recentReqs: z.array(base64url32Schema).optional(),
    }),
    revocations: z.record(base64url32Schema, z.object({ seq: counterSchema, token: z.string() })),
    lkh: base64url32Schema.optional(),
    activationId: z.string().optional(),
    server: serverUrlSchema().optional(),
    relay: serverUrlSchema().optional(),
    bundle: z.string().optional(),
    branding: z.string().optional(),
    links: z.string().optional(),
    renewAfter: counterSchema.optional(),
    renewSeconds: counterSchema.optional(),
    reactivateAfter: counterSchema.optional(),
    serverStatus: serverStatusSchema.optional(),
    serverReason: z.string().optional(),
    serverEpoch: counterSchema.optional(),
    paused: z.literal(true).optional(),
    pendingDeactivation: z
      .array(z.object({ sub: z.string(), src: serverUrlSchema(), epoch: counterSchema }))
      .max(PENDING_DEACTIVATIONS_MAX)
      .optional(),
    requestKeys: z.record(base64url32Schema, base64url32Schema).optional(),
    leaseKind: z.enum(["lease", "borrow"]).optional(),
    released: z.object({ sub: z.string(), src: serverUrlSchema(), epoch: counterSchema }).optional(),
    trialNonce: z.string().optional(),
    updateChannel: z.string().optional(),
  });
});

type SavedRecord = z.infer<ReturnType<typeof savedStateSchema>>;

export type SavedIdentity = SavedRecord["identity"];

export type PendingDeactivation = NonNullable<SavedRecord["pendingDeactivation"]>[number];

export interface SavedState extends Omit<SavedRecord, "v" | "memory" | "revocations"> {
  memory: DocumentMemory;
  revocations: StoredRevocations;
}

export interface Identity {
  jwk: CompositeJwk;
  privateKey: string;
  jkt: string;
}

export function encodeState(state: SavedState): string {
  return JSON.stringify({ v: STATE_VERSION, ...state });
}

export function decodeState(data: string, product: string): SavedState {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch (error) {
    throw invalidConfig("storage", error);
  }
  const parsed = savedStateSchema().safeParse(value);
  if (!parsed.success || parsed.data.product !== product) {
    throw invalidConfig("storage");
  }
  const { v: _version, ...state } = parsed.data;
  return state;
}

export function isDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  const keysOf = (value: object) =>
    Object.keys(value).filter((key) => (value as Record<string, unknown>)[key] !== undefined);
  const keys = keysOf(a);
  return (
    keys.length === keysOf(b).length &&
    keys.every((key) => isDeepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}

export async function newIdentity(): Promise<SavedIdentity> {
  const { seed } = await generateSigningKey();
  return { seed };
}

export async function openIdentity(saved: SavedIdentity): Promise<Identity> {
  try {
    const jwk: CompositeJwk = { kty: "AKP", alg: "mldsa65-ed25519", pub: await publicKeyOf(saved.seed) };
    return { jwk, privateKey: saved.seed, jkt: await thumbprint(publicKeyFromJwk(jwk)) };
  } catch (error) {
    throw invalidConfig("storage", error);
  }
}
