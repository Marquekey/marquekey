import { randomBytes } from "node:crypto";
import { distributionIssuers } from "@marquekey/db/enterprise/distribution";
import { type KmsKeyPurpose, kmsKeys } from "@marquekey/db/enterprise/kms";
import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { issuerKeys, roots } from "@marquekey/db/trust";
import {
  type CompositeSignatureParts,
  type ExternalSigner,
  type SignatureDomain,
  type SigningKey,
  signComposite,
  verifyComposite,
} from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNotNull } from "drizzle-orm";
import { recordEvent } from "../../audit/audit.service.ts";
import type { Deps, Tx } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { AppError } from "../../infra/errors.ts";
import { instanceSetting } from "../../infra/settings.ts";
import { emitNotice } from "../../notifications/notifications.service.ts";
import {
  KMS_MESSAGE_LIMITS,
  type KmsAdapter,
  KmsKeyWrongAlgorithm,
  KmsProviderFailure,
  kmsAdapter,
  kmsContext,
  type SupportedProvider,
} from "./kms.providers.ts";

export type KmsKeyRow = typeof kmsKeys.$inferSelect;

type Db = Deps["db"];

const SYSTEM = { type: "system" } as const;
const SECOND_MS = 1_000;
const PROOF_BYTES = 32;
const LINE_FEED = 0x0a;

const failedUntil = new Map<string, number>();
const publicKeys = new Map<string, { publicKey: string; until: number }>();

export type KmsFailureCode = "kms_unavailable" | "kms_message_too_large";

export class KmsUnavailable extends AppError {
  readonly key: KmsKeyRow;
  readonly failure: KmsFailureCode;

  constructor(key: KmsKeyRow, tooLarge?: { size: number; limit: number }) {
    super(
      tooLarge ? "kms_message_too_large" : "kms_unavailable",
      tooLarge
        ? defineMessage("the document has {size} bytes and the key management service signs up to {limit}")
        : defineMessage("the key management service does not answer"),
      tooLarge ?? {},
    );
    this.key = key;
    this.failure = tooLarge ? "kms_message_too_large" : "kms_unavailable";
    this.withAfterRollback(async (deps) => {
      const scoped = await withVendor(deps, key.vendorId);
      await scoped.db.transaction((tx) => recordKmsFailure(scoped, tx, key, this.failure));
    });
  }
}

export class KmsMessageTooLarge extends KmsUnavailable {
  constructor(key: KmsKeyRow, size: number, limit: number) {
    super(key, { size, limit });
  }
}

export function kmsCredentialsAad(row: Pick<KmsKeyRow, "vendorId" | "id">): string {
  return `kms_keys:${row.vendorId}:${row.id}`;
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

export async function verifiesPrefixed(
  publicKey: string,
  prefixed: Uint8Array,
  parts: CompositeSignatureParts,
): Promise<boolean> {
  const algorithmEnd = prefixed.indexOf(LINE_FEED);
  const domainEnd = prefixed.indexOf(LINE_FEED, algorithmEnd + 1);
  if (algorithmEnd < 0 || domainEnd < 0) {
    return false;
  }
  const domain = Buffer.from(prefixed.subarray(algorithmEnd + 1, domainEnd)).toString("utf8") as SignatureDomain;
  try {
    await verifyComposite(publicKey, domain, prefixed.subarray(domainEnd + 1), concat(parts.mldsa, parts.ed25519));
    return true;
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
      mldsaKeyRef: key.mldsaKeyRef,
      ed25519KeyRef: key.ed25519KeyRef,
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

function noticeOf(key: KmsKeyRow, code: KmsFailureCode) {
  return {
    provider: key.provider,
    mldsaKeyRef: key.mldsaKeyRef,
    ed25519KeyRef: key.ed25519KeyRef,
    code,
  };
}

async function noticeTooLarge(deps: Pick<Deps, "now">, tx: Tx, key: KmsKeyRow) {
  const at = deps.now();
  await emitNotice(tx, {
    type: "kms_key.failed",
    vendorId: key.vendorId,
    resellerId: null,
    subject: { type: "kms_key", ref: key.id, name: key.mldsaKeyRef },
    dedupeKey: `kms_key:${key.id}:too_large:${at.toISOString().slice(0, 10)}`,
    data: noticeOf(key, "kms_message_too_large"),
    at,
  });
}

export async function recordKmsFailure(
  deps: Pick<Deps, "now">,
  tx: Tx,
  key: KmsKeyRow,
  code: KmsFailureCode = "kms_unavailable",
) {
  if (code === "kms_message_too_large") {
    return;
  }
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
    subject: { type: "kms_key", ref: key.id, name: key.mldsaKeyRef },
    dedupeKey: `kms_key:${key.id}:${at.toISOString().slice(0, 10)}`,
    data: noticeOf(key, "kms_unavailable"),
    at,
  });
}

export async function recordKmsJobFailure(
  deps: Pick<Deps, "now">,
  tx: Tx,
  key: KmsKeyRow,
  code: KmsFailureCode = "kms_unavailable",
) {
  if (code === "kms_message_too_large") {
    await noticeTooLarge(deps, tx, key);
    return;
  }
  await recordKmsFailure(deps, tx, key, code);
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
  if (!(error instanceof KmsProviderFailure || error instanceof KmsKeyWrongAlgorithm)) {
    throw error;
  }
  const backoffSeconds = await instanceSetting(db, "kms.failureBackoffSeconds");
  failedUntil.set(key.id, deps.now().getTime() + backoffSeconds * SECOND_MS);
  throw new KmsUnavailable(key);
}

async function provenParts(adapter: KmsAdapter, key: KmsKeyRow, message: Uint8Array) {
  const parts = await adapter.sign(message, key.publicKey);
  if (!(await verifiesPrefixed(key.publicKey, message, parts))) {
    throw new KmsProviderFailure("the signature does not verify");
  }
  return parts;
}

function signerOf(deps: Deps, db: Db, key: KmsKeyRow): ExternalSigner {
  return async (message) => {
    const isBackingOff = (failedUntil.get(key.id) ?? 0) > deps.now().getTime();
    if (key.status === "retired" || isBackingOff) {
      throw new KmsUnavailable(key);
    }
    const adapter = await adapterOf(deps, db, key);
    if (adapter.messageLimit !== null && message.length > adapter.messageLimit) {
      throw new KmsMessageTooLarge(key, message.length, adapter.messageLimit);
    }
    const parts = await provenParts(adapter, key, message).catch((error: unknown) => failed(deps, db, key, error));
    await markWorking(db, key);
    return parts;
  };
}

export async function kmsSigningKey(deps: Deps, db: Db, vendorId: string, id: string): Promise<SigningKey> {
  return signerOf(deps, db, await keyRowOf(db, vendorId, id));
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

export async function proveKmsKey(deps: Deps, db: Db, key: KmsKeyRow) {
  const adapter = await adapterOf(deps, db, key);
  try {
    if ((await currentPublicKey(deps, db, key, adapter)) !== key.publicKey) {
      throw new KmsProviderFailure("the service holds another key");
    }
    const challenge = new Uint8Array(randomBytes(PROOF_BYTES));
    const signature = await signComposite((message) => provenParts(adapter, key, message), "key-proof:v1", challenge);
    await verifyComposite(key.publicKey, "key-proof:v1", challenge, signature).catch(() => {
      throw new KmsProviderFailure("the signature does not verify");
    });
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

export async function kmsMessageLimitOfMode(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string },
): Promise<number | null> {
  const [issuerProviders, resellerProviders, rootProviders] = await Promise.all([
    tx
      .select({ provider: kmsKeys.provider })
      .from(issuerKeys)
      .innerJoin(kmsKeys, and(eq(kmsKeys.vendorId, issuerKeys.vendorId), eq(kmsKeys.id, issuerKeys.kmsKeyId)))
      .where(
        and(
          eq(issuerKeys.vendorId, scope.vendorId),
          eq(issuerKeys.productId, scope.productId),
          eq(issuerKeys.mode, scope.mode),
          eq(issuerKeys.status, "active"),
          isNotNull(issuerKeys.kmsKeyId),
        ),
      ),
    tx
      .select({ provider: kmsKeys.provider })
      .from(resellerIssuers)
      .innerJoin(kmsKeys, and(eq(kmsKeys.vendorId, resellerIssuers.vendorId), eq(kmsKeys.id, resellerIssuers.kmsKeyId)))
      .where(
        and(
          eq(resellerIssuers.vendorId, scope.vendorId),
          eq(resellerIssuers.productId, scope.productId),
          eq(resellerIssuers.mode, scope.mode),
          eq(resellerIssuers.status, "active"),
          isNotNull(resellerIssuers.kmsKeyId),
        ),
      ),
    tx
      .select({ provider: kmsKeys.provider })
      .from(roots)
      .innerJoin(kmsKeys, and(eq(kmsKeys.vendorId, roots.vendorId), eq(kmsKeys.id, roots.kmsKeyId)))
      .where(
        and(
          eq(roots.vendorId, scope.vendorId),
          eq(roots.productId, scope.productId),
          eq(roots.mode, scope.mode),
          eq(roots.status, "active"),
        ),
      ),
  ]);
  const limits = [...issuerProviders, ...resellerProviders, ...rootProviders].flatMap(({ provider }) => {
    const limit = provider === "aws_kms" ? null : KMS_MESSAGE_LIMITS[provider];
    return limit === null ? [] : [limit];
  });
  return limits.length === 0 ? null : Math.min(...limits);
}
