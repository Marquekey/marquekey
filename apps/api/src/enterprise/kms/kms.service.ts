import type { Db, Tx } from "@marquekey/db";
import { type KmsKeyPurpose, kmsKeys } from "@marquekey/db/enterprise/kms";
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
  KmsKeyNotEd25519,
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
  verifiesWith,
} from "./kms.signer.ts";

const PROOF_MESSAGE = new TextEncoder().encode("marquekey kms key proof");

export interface KmsKeyInput {
  provider: SupportedProvider;
  keyRef: string;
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
    keyRef: row.keyRef,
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

async function provenDescription(deps: Deps, input: KmsKeyInput, credentials: unknown) {
  try {
    const adapter = kmsAdapter(await kmsContext(deps, deps.db), { ...input, credentials });
    const description = await adapter.describe();
    const signature = await adapter.sign(PROOF_MESSAGE);
    if (!(await verifiesWith(description.publicKey, PROOF_MESSAGE, signature))) {
      throw new KmsKeyNotEd25519(input.keyRef);
    }
    return description;
  } catch (error) {
    if (error instanceof KmsKeyNotEd25519) {
      throw new AppError("kms_key_not_ed25519", defineMessage("the key has to be an Ed25519 key"));
    }
    if (error instanceof KmsInvalidReference) {
      throw invalidCredentials("keyRef", "this is not a reference of a key of the service");
    }
    if (error instanceof KmsProviderFailure) {
      throw new AppError(
        "invalid_request",
        defineMessage("credentials: the key management service did not sign with this key and these credentials"),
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
          ...description,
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
  const isWorking = await proveKmsKey(deps, deps.db, key, PROOF_MESSAGE).then(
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
