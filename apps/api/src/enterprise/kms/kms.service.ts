import { randomBytes } from "node:crypto";
import type { Db, Tx } from "@marquekey/db";
import { type KmsKeyPurpose, kmsKeys } from "@marquekey/db/enterprise/kms";
import {
  COMPOSITE_BYTES,
  type CompositeSignatureParts,
  generateSigningKey,
  signComposite,
  verifyComposite,
} from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, desc, eq, ne, sql } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../../audit/audit.service.ts";
import { assertWithinLimit, capabilityLimit } from "../../capabilities/capabilities.service.ts";
import type { Deps, Principal } from "../../infra/context.ts";
import { AppError, isUniqueViolation } from "../../infra/errors.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import {
  CREDENTIAL_SCHEMAS,
  KmsInvalidReference,
  KmsKeyWrongAlgorithm,
  KmsProviderFailure,
  kmsAdapter,
  kmsContext,
  type SupportedProvider,
} from "./kms.providers.ts";
import {
  isKmsKeyLive,
  type KmsKeyRow,
  KmsUnavailable,
  kmsCredentialsAad,
  proveKmsKey,
  recordKmsFailure,
} from "./kms.signer.ts";

const PROOF_BYTES = 32;

export interface KmsKeyInput {
  provider: SupportedProvider;
  mldsaKeyRef: string;
  ed25519KeyRef: string;
  purpose: KmsKeyPurpose;
  credentials: Record<string, unknown>;
}

function notFound() {
  return new AppError("not_found", defineMessage("key not found"));
}

function assertVendorWide(principal: Principal) {
  if (principal.resellerId !== null || principal.productIds) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

export function kmsKeyView(row: KmsKeyRow) {
  return {
    id: row.id,
    provider: row.provider,
    mldsaKeyRef: row.mldsaKeyRef,
    ed25519KeyRef: row.ed25519KeyRef,
    publicKey: row.publicKey,
    purpose: row.purpose,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listKmsKeys(deps: Deps, principal: Principal) {
  assertVendorWide(principal);
  const rows = await deps.db
    .select()
    .from(kmsKeys)
    .where(eq(kmsKeys.vendorId, principal.vendorId))
    .orderBy(desc(kmsKeys.createdAt), desc(kmsKeys.id));
  return { data: rows.map(kmsKeyView) };
}

async function ownedKey(db: Deps["db"], principal: Principal, id: string) {
  assertVendorWide(principal);
  const [row] = await db
    .select()
    .from(kmsKeys)
    .where(and(eq(kmsKeys.vendorId, principal.vendorId), eq(kmsKeys.id, id)));
  if (!row) {
    throw notFound();
  }
  return row;
}

function invalidCredentials(field: string, reason: string) {
  return new AppError("invalid_request", defineMessage("{field}: {reason}"), { field, reason }, { setting: field });
}

const ED25519_PUBLIC_KEY_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
const MLDSA_PUBLIC_KEY_BYTES = COMPOSITE_BYTES.publicKey - ED25519_PUBLIC_KEY_BYTES;
const MLDSA_SIGNATURE_BYTES = COMPOSITE_BYTES.signature - ED25519_SIGNATURE_BYTES;

function wrongAlgorithm(input: KmsKeyInput, error: KmsKeyWrongAlgorithm) {
  const setting = error.message === input.ed25519KeyRef ? "ed25519KeyRef" : "mldsaKeyRef";
  return new AppError(
    "kms_key_wrong_algorithm",
    defineMessage("the keys have to be an ML-DSA-65 key and an Ed25519 key of the same service"),
    {},
    { setting },
  );
}

function halfOfWrongSize(input: KmsKeyInput, parts: CompositeSignatureParts | undefined) {
  return parts !== undefined && parts.mldsa.length === MLDSA_SIGNATURE_BYTES ? input.ed25519KeyRef : input.mldsaKeyRef;
}

async function isMldsaHalfValid(publicKey: string, challenge: Uint8Array, signature: string): Promise<boolean> {
  const local = await generateSigningKey();
  const localSignature = Buffer.from(await signComposite(local.seed, "key-proof:v1", challenge), "base64url");
  const mixedKey = Buffer.concat([
    Buffer.from(publicKey, "base64url").subarray(0, MLDSA_PUBLIC_KEY_BYTES),
    Buffer.from(local.publicKey, "base64url").subarray(MLDSA_PUBLIC_KEY_BYTES),
  ]);
  const mixedSignature = Buffer.concat([
    Buffer.from(signature, "base64url").subarray(0, MLDSA_SIGNATURE_BYTES),
    localSignature.subarray(MLDSA_SIGNATURE_BYTES),
  ]);
  return verifyComposite(mixedKey, "key-proof:v1", challenge, mixedSignature).then(
    () => true,
    () => false,
  );
}

async function provenDescription(deps: Deps, input: KmsKeyInput, credentials: unknown) {
  try {
    const adapter = kmsAdapter(await kmsContext(deps, deps.db), { ...input, credentials });
    const description = await adapter.describe();
    const challenge = new Uint8Array(randomBytes(PROOF_BYTES));
    let parts: CompositeSignatureParts | undefined;
    const signature = await signComposite(
      async (message) => {
        parts = await adapter.sign(message, description.publicKey);
        return parts;
      },
      "key-proof:v1",
      challenge,
    ).catch((error: unknown) => {
      throw error instanceof KmsProviderFailure ? error : new KmsKeyWrongAlgorithm(halfOfWrongSize(input, parts));
    });
    await verifyComposite(description.publicKey, "key-proof:v1", challenge, signature).catch(async () => {
      const isMldsaValid = await isMldsaHalfValid(description.publicKey, challenge, signature);
      throw new KmsKeyWrongAlgorithm(isMldsaValid ? input.ed25519KeyRef : input.mldsaKeyRef);
    });
    return description;
  } catch (error) {
    if (error instanceof KmsKeyWrongAlgorithm) {
      throw wrongAlgorithm(input, error);
    }
    if (error instanceof KmsInvalidReference) {
      const field = error.message === input.ed25519KeyRef ? "ed25519KeyRef" : "mldsaKeyRef";
      throw invalidCredentials(field, "this is not a reference of a key of the service");
    }
    if (error instanceof KmsProviderFailure) {
      throw new AppError(
        "invalid_request",
        defineMessage("credentials: the key management service did not sign with these keys and these credentials"),
        {},
        { setting: "credentials" },
      );
    }
    throw error;
  }
}

async function keysInUse(db: Db | Tx, vendorId: string): Promise<number> {
  const [counted] = await db
    .select({ used: count() })
    .from(kmsKeys)
    .where(and(eq(kmsKeys.vendorId, vendorId), ne(kmsKeys.status, "retired")));
  return counted?.used ?? 0;
}

export async function createKmsKey(deps: Deps, principal: Principal, input: KmsKeyInput) {
  assertVendorWide(principal);
  await assertOwnerProof(deps, principal);
  const { vendorId } = principal;
  const credentials = CREDENTIAL_SCHEMAS[input.provider].safeParse(input.credentials);
  if (!credentials.success) {
    const issue = credentials.error.issues[0];
    throw invalidCredentials(`credentials.${issue?.path.join(".") ?? ""}`, issue?.message ?? "invalid");
  }
  const limitUse = { vendorId, limitKey: "kms.keys" as const, actor: principalActor(principal) };
  await assertWithinLimit(deps, { ...limitUse, used: await keysInUse(deps.db, vendorId) });
  const description = await provenDescription(deps, input, credentials.data);
  const limit = await capabilityLimit(deps, "kms.keys", vendorId);
  const now = deps.now();
  const outcome = await deps.db
    .transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`kms_keys:${vendorId}`}))`);
      const used = await keysInUse(tx, vendorId);
      if (limit !== null && used >= limit) {
        return { kind: "limit" as const, used };
      }
      const id = newId("kms_", now);
      const credentialsEnc = await deps.secrets.seal(
        tx,
        { vendorId },
        JSON.stringify(credentials.data),
        kmsCredentialsAad({ vendorId, id }),
      );
      const [row] = await tx
        .insert(kmsKeys)
        .values({
          id,
          vendorId,
          mldsaKeyRef: description.mldsaKeyRef,
          ed25519KeyRef: description.ed25519KeyRef,
          publicKey: description.publicKey,
          provider: input.provider,
          purpose: input.purpose,
          credentialsEnc,
          createdAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the key was not stored");
      }
      await recordForPrincipal(tx, principal, {
        action: "kms_key.added",
        vendorId,
        at: now,
        data: { keyId: id, provider: input.provider, purpose: input.purpose },
      });
      return { kind: "created" as const, row };
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new AppError("kms_key_in_use", defineMessage("this key is already registered"));
      }
      throw error;
    });
  if (outcome.kind === "limit") {
    await assertWithinLimit(deps, { ...limitUse, used: outcome.used });
    throw new Error("the kms.keys limit was reached without its error");
  }
  return kmsKeyView(outcome.row);
}

export async function testKmsKey(deps: Deps, principal: Principal, id: string) {
  const key = await ownedKey(deps.db, principal, id);
  const isWorking = await proveKmsKey(deps, deps.db, key).then(
    () => true,
    async (error: unknown) => {
      if (!(error instanceof KmsUnavailable)) {
        throw error;
      }
      await deps.db.transaction((tx) => recordKmsFailure(deps, tx, key));
      return false;
    },
  );
  return { isWorking, kmsKey: kmsKeyView(await ownedKey(deps.db, principal, id)) };
}

export async function retireKmsKey(deps: Deps, principal: Principal, id: string) {
  assertVendorWide(principal);
  await assertOwnerProof(deps, principal);
  const row = await deps.db.transaction(async (tx) => {
    const [key] = await tx
      .select()
      .from(kmsKeys)
      .where(and(eq(kmsKeys.vendorId, principal.vendorId), eq(kmsKeys.id, id)))
      .for("update");
    if (!key) {
      throw notFound();
    }
    if (await isKmsKeyLive(tx, principal.vendorId, id, deps.now())) {
      throw new AppError("kms_key_in_use", defineMessage("rotate what signs with this key before removing it"));
    }
    const [retired] = await tx
      .update(kmsKeys)
      .set({ status: "retired" })
      .where(and(eq(kmsKeys.vendorId, principal.vendorId), eq(kmsKeys.id, id)))
      .returning();
    return retired ?? key;
  });
  return kmsKeyView(row);
}
