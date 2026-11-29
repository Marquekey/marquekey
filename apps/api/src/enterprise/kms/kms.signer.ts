import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { type KmsKeyPurpose, kmsKeys } from "@marquekey/db/enterprise/kms";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { issuerKeys, roots } from "@marquekey/db/trust";
import type { SigningKey } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import type { Deps, Tx } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError } from "../../infra/errors.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { emitNotice } from "../../notifications/notifications.service.ts";
import {
  type KmsAdapter,
  KmsKeyNotEd25519,
  KmsProviderFailure,
  kmsAdapter,
  kmsContext,
  type SupportedProvider,
} from "./kms.providers.ts";

export type KmsKeyRow = typeof kmsKeys.$inferSelect;

type Db = Deps["db"];

const SYSTEM = { type: "system" } as const;
const ED25519 = { name: "Ed25519" } as const;
const SECOND_MS = 1_000;

const failedUntil = new Map<string, number>();
const publicKeys = new Map<string, { publicKey: string; until: number }>();

export class KmsUnavailable extends AppError {
  readonly key: KmsKeyRow;

  constructor(key: KmsKeyRow) {
    super("kms_unavailable", defineMessage("the key management service does not answer"));
    this.key = key;
    this.withAfterRollback(async (deps) => {
      const scoped = await withVendor(deps, key.vendorId);
      await scoped.db.transaction((tx) => recordKmsFailure(scoped, tx, key));
    });
  }
}

export function kmsCredentialsAad(row: Pick<KmsKeyRow, "vendorId" | "id">): string {
  return `kms_keys:${row.vendorId}:${row.id}`;
}

export async function verifiesWith(publicKey: string, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), ED25519, false, ["verify"]);
    return await crypto.subtle.verify(ED25519, key, new Uint8Array(signature), new Uint8Array(message));
  } catch {
    return false;
  }
}

async function adapterOf(deps: Deps, db: Db, key: KmsKeyRow): Promise<KmsAdapter> {
  if (key.provider === "aws_kms") {
    throw new KmsUnavailable(key);
  }
  try {
    const opened = await deps.secrets.open(db, { vendorId: key.vendorId }, key.credentialsEnc, kmsCredentialsAad(key));
    return kmsAdapter(await kmsContext(deps, db), {
      provider: key.provider satisfies SupportedProvider,
      keyRef: key.keyRef,
      credentials: JSON.parse(opened),
    });
  } catch {
    throw new KmsUnavailable(key);
  }
}

async function keyRowOf(db: Db, vendorId: string, id: string): Promise<KmsKeyRow> {
  const [row] = await db
    .select()
    .from(kmsKeys)
    .where(and(eq(kmsKeys.vendorId, vendorId), eq(kmsKeys.id, id)));
  if (!row) {
    throw new AppError("not_found", defineMessage("key not found"));
  }
  return row;
}

export async function recordKmsFailure(deps: Pick<Deps, "now">, tx: Tx, key: KmsKeyRow) {
  const at = deps.now();
  const [changed] = await tx
    .update(kmsKeys)
    .set({ status: "failing" })
    .where(and(eq(kmsKeys.vendorId, key.vendorId), eq(kmsKeys.id, key.id), eq(kmsKeys.status, "active")))
    .returning({ id: kmsKeys.id });
  if (!changed) {
    return;
  }
  await recordEvent(tx, SYSTEM, {
    action: "kms_key.failed",
    vendorId: key.vendorId,
    at,
    data: { keyId: key.id, provider: key.provider },
  });
  await emitNotice(tx, {
    type: "kms_key.failed",
    vendorId: key.vendorId,
    resellerId: null,
    subject: { type: "kms_key", ref: key.id, name: key.keyRef },
    dedupeKey: `kms_key:${key.id}:${at.toISOString().slice(0, 10)}`,
    data: { provider: key.provider, keyRef: key.keyRef },
    at,
  });
}

async function markWorking(db: Db, key: KmsKeyRow) {
  failedUntil.delete(key.id);
  if (key.status !== "failing") {
    return;
  }
  await db
    .update(kmsKeys)
    .set({ status: "active" })
    .where(and(eq(kmsKeys.vendorId, key.vendorId), eq(kmsKeys.id, key.id), eq(kmsKeys.status, "failing")));
}

async function failed(deps: Deps, db: Db, key: KmsKeyRow, error: unknown): Promise<never> {
  if (!(error instanceof KmsProviderFailure || error instanceof KmsKeyNotEd25519)) {
    throw error;
  }
  const backoffSeconds = await instanceSetting(db, "kms.failureBackoffSeconds");
  failedUntil.set(key.id, deps.now().getTime() + backoffSeconds * SECOND_MS);
  throw new KmsUnavailable(key);
}

async function provenSignature(adapter: KmsAdapter, key: KmsKeyRow, message: Uint8Array) {
  const signature = await adapter.sign(message);
  if (!(await verifiesWith(key.publicKey, message, signature))) {
    throw new KmsProviderFailure("the signature does not verify");
  }
  return signature;
}

export async function kmsSigningKey(deps: Deps, db: Db, vendorId: string, id: string): Promise<SigningKey> {
  const key = await keyRowOf(db, vendorId, id);
  return async (message) => {
    const isBackingOff = (failedUntil.get(key.id) ?? 0) > deps.now().getTime();
    if (key.status === "retired" || isBackingOff) {
      throw new KmsUnavailable(key);
    }
    const adapter = await adapterOf(deps, db, key);
    const signature = await provenSignature(adapter, key, message).catch((error: unknown) =>
      failed(deps, db, key, error),
    );
    await markWorking(db, key);
    return signature;
  };
}

async function currentPublicKey(deps: Deps, db: Db, key: KmsKeyRow, adapter: KmsAdapter): Promise<string> {
  const now = deps.now().getTime();
  const cached = publicKeys.get(key.id);
  if (cached && cached.until > now) {
    return cached.publicKey;
  }
  const { publicKey } = await adapter.describe();
  const seconds = await instanceSetting(db, "kms.publicKeyCacheSeconds");
  publicKeys.set(key.id, { publicKey, until: now + seconds * SECOND_MS });
  return publicKey;
}

export async function proveKmsKey(deps: Deps, db: Db, key: KmsKeyRow, message: Uint8Array) {
  const adapter = await adapterOf(deps, db, key);
  try {
    if ((await currentPublicKey(deps, db, key, adapter)) !== key.publicKey) {
      throw new KmsProviderFailure("the service holds another key");
    }
    await provenSignature(adapter, key, message);
  } catch (error) {
    await failed(deps, db, key, error);
  }
  await markWorking(db, key);
}

async function referencesOf(db: Db, vendorId: string, id: string, now: Date) {
  const [issuers, resellers, distribution, rootRows] = await Promise.all([
    db
      .select({ status: issuerKeys.status })
      .from(issuerKeys)
      .where(and(eq(issuerKeys.vendorId, vendorId), eq(issuerKeys.kmsKeyId, id))),
    db
      .select({ status: resellerIssuers.status })
      .from(resellerIssuers)
      .where(and(eq(resellerIssuers.vendorId, vendorId), eq(resellerIssuers.kmsKeyId, id))),
    db
      .select({ status: distributionIssuers.status })
      .from(distributionIssuers)
      .where(and(eq(distributionIssuers.vendorId, vendorId), eq(distributionIssuers.kmsKeyId, id))),
    db
      .select({ status: roots.status, certificatesUntil: roots.certificatesUntil })
      .from(roots)
      .where(and(eq(roots.vendorId, vendorId), eq(roots.kmsKeyId, id))),
  ]);
  const isOver = (status: string) => status === "retired" || status === "revoked";
  const servesInstances = (root: (typeof rootRows)[number]) =>
    root.status === "active" || (root.status === "retired" && (root.certificatesUntil ?? now) > now);
  return {
    isReferenced: issuers.length + resellers.length + distribution.length + rootRows.length > 0,
    isLive:
      [...issuers, ...resellers, ...distribution].some((row) => !isOver(row.status)) || rootRows.some(servesInstances),
  };
}

export async function isKmsKeyLive(db: Db, vendorId: string, id: string, now: Date): Promise<boolean> {
  return (await referencesOf(db, vendorId, id, now)).isLive;
}

export async function claimKmsKey(
  deps: Deps,
  tx: Tx,
  input: { vendorId: string; id: string; purpose: KmsKeyPurpose },
): Promise<KmsKeyRow> {
  const { vendorId, id, purpose } = input;
  const [key] = await tx
    .select()
    .from(kmsKeys)
    .where(and(eq(kmsKeys.vendorId, vendorId), eq(kmsKeys.id, id)))
    .for("update");
  if (!key) {
    throw new AppError("not_found", defineMessage("key not found"));
  }
  if (key.purpose !== purpose || key.status !== "active") {
    throw new AppError(
      "invalid_request",
      defineMessage("kmsKeyId: this key has to be active and meant for {purpose}"),
      { purpose },
    );
  }
  if ((await referencesOf(tx, vendorId, id, deps.now())).isReferenced) {
    throw new AppError("kms_key_in_use", defineMessage("this key already signs for another issuer or root"));
  }
  return key;
}
