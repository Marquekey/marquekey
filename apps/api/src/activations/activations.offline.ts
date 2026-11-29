import { type OfflineRequestKind, offlineRequests } from "@marquekey/db/activations";
import {
  ACTIVATION_REQUEST_TYP,
  DEACTIVATION_REQUEST_TYP,
  QR_PREFIX,
  REFRESH_REQUEST_TYP,
  REQUEST_LIFETIMES,
} from "@marquekey/format/schemas";
import {
  type ActivationRequestClaims,
  decodeRequestQr,
  FormatError,
  type RefreshRequestClaims,
  RequestError,
  type VerifiedRequest,
  verifyActivationRequest,
  verifyDeactivationRequest,
  verifyRefreshRequest,
} from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { hashLicenseKeyLkh } from "@marquekey/platform/secrets";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { isFloatingPlan } from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Actor, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import {
  assertLicenseServes,
  type LicenseRow,
  licenseForDocument,
  servesLicense,
} from "../licenses/licenses.documents.ts";
import { isCurrentKey } from "../licenses/licenses.keys.ts";
import { licenseEventBase, ownedLicense } from "../licenses/licenses.view.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import { evaluateReportedLimits, type PendingLimits } from "../usage/usage.limits.ts";
import { recordUsageReport } from "../usage/usage.service.ts";
import { type ActivationRow, issueActivationDocument, refreshActivationDocument } from "./activations.documents.ts";
import { holdLease } from "./activations.leases.ts";
import {
  acceptedAt,
  activationView,
  assertNotManagedByTrial,
  assertTrialInstance,
  claimRequest,
  deactivateActivation,
  instanceActor,
  laterOf,
  liveActivationOf,
  ownedActivation,
  reportingOf,
  upsertActivation,
} from "./activations.service.ts";

type SignedClaims = (ActivationRequestClaims | RefreshRequestClaims) & { hostname?: string };

export interface OfflineIssue {
  borrowSeconds?: number | undefined;
}

export interface Uploader {
  actor: Actor;
  uploadedBy: string;
}

interface Upload<Claims> {
  uploader: Uploader;
  verified: VerifiedRequest<Claims>;
}

export interface OfflineTarget {
  kind: OfflineRequestKind;
  lkh: string | null;
  sub: string | null;
}

type Issued = { activationId: string; bundle: string; renewAfter: string; isCreated: boolean };

export interface Uploaded<Result> {
  offlineRequestId: string;
  result: Result;
  pending?: PendingLimits | null;
}

const KINDS_BY_TYP: Readonly<Record<string, OfflineRequestKind>> = {
  [ACTIVATION_REQUEST_TYP]: "activation",
  [REFRESH_REQUEST_TYP]: "refresh",
  [DEACTIVATION_REQUEST_TYP]: "deactivation",
};

export function uploaderOf(principal: Principal): Uploader {
  return { actor: principalActor(principal), uploadedBy: principal.apiKey?.id ?? principal.userId };
}

function expiredUpload() {
  return invalidUpload(
    "expired_request",
    defineMessage("the offline request is older than the oldest one accepted; generate a new one"),
  );
}

function invalidUpload(cause: string, message = defineMessage("the offline request is not valid: {cause}")) {
  return new AppError("invalid_request", message, { cause }, { cause });
}

function rejectedUpload(error: unknown): Error {
  if (error instanceof FormatError && error.code === "wrong_audience") {
    return new AppError("unknown_product", defineMessage("the offline request is for another product"));
  }
  if (error instanceof FormatError && error.code === "mode_mismatch") {
    return new AppError("mode_mismatch", defineMessage("the offline request is for another mode"));
  }
  if (error instanceof RequestError && error.code === "expired_request") {
    return expiredUpload();
  }
  if (error instanceof FormatError || error instanceof RequestError) {
    return invalidUpload(error.code);
  }
  return error instanceof Error ? error : new Error(String(error));
}

export function licenseMismatch() {
  return new AppError("license_mismatch", defineMessage("the offline request was made for another license"));
}

function noBundle() {
  return new AppError("no_bundle", defineMessage("the activation is deactivated or its license is not active"));
}

function replayedUpload() {
  return new AppError("replayed_request", defineMessage("this offline request was already processed")).withStatus(409);
}

export async function offlineRequestToken(text: string): Promise<string> {
  const trimmed = text.trim();
  return trimmed.startsWith(QR_PREFIX)
    ? decodeRequestQr(trimmed).catch((error: unknown) => {
        throw rejectedUpload(error);
      })
    : trimmed;
}

export function offlineRequestKind(token: string): OfflineRequestKind {
  const [header = ""] = token.split(".");
  let typ: unknown;
  try {
    typ = (JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { typ?: unknown }).typ;
  } catch {
    typ = undefined;
  }
  const kind = typeof typ === "string" ? KINDS_BY_TYP[typ] : undefined;
  if (!kind) {
    throw invalidUpload("unsupported_request");
  }
  return kind;
}

export function offlineRequestTarget(token: string): OfflineTarget {
  const kind = offlineRequestKind(token);
  const [, payload = ""] = token.split(".");
  let claims: { lkh?: unknown; sub?: unknown };
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as typeof claims;
  } catch {
    throw invalidUpload("malformed");
  }
  return {
    kind,
    lkh: typeof claims?.lkh === "string" ? claims.lkh : null,
    sub: typeof claims?.sub === "string" ? claims.sub : null,
  };
}

async function verifiedUpload<Claims extends { iat: number }>(
  deps: Deps,
  tx: Tx,
  input: { vendorId: string; text: string },
  verify: (token: string, now: number) => Promise<VerifiedRequest<Claims>>,
): Promise<VerifiedRequest<Claims>> {
  const now = numericDate(deps.now());
  const token = await offlineRequestToken(input.text);
  const verified = await verify(token, now).catch((error: unknown) => {
    throw rejectedUpload(error);
  });
  const maxAge = await vendorSetting(tx, input.vendorId, "offline.requestMaxAgeSeconds");
  if (now - verified.claims.iat >= maxAge) {
    throw expiredUpload();
  }
  return verified;
}

async function claimUpload(tx: Tx, verified: VerifiedRequest<{ iat: number }>) {
  if (!(await claimRequest(tx, verified, REQUEST_LIFETIMES.fileSeconds))) {
    throw replayedUpload();
  }
}

async function recordUpload(
  deps: Pick<Deps, "now">,
  tx: Tx,
  scope: Pick<LicenseRow, "vendorId" | "productId" | "mode">,
  input: { kind: OfflineRequestKind; upload: Upload<unknown>; result: Record<string, unknown> },
): Promise<string> {
  const { uploader, verified } = input.upload;
  const [recorded] = await tx
    .insert(offlineRequests)
    .values({
      id: newId("ofr_", deps.now()),
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      kind: input.kind,
      requestHash: Buffer.from(verified.fingerprint, "base64url").toString("hex"),
      uploadedBy: uploader.uploadedBy,
      result: input.result,
    })
    .onConflictDoNothing()
    .returning({ id: offlineRequests.id });
  if (!recorded) {
    throw replayedUpload();
  }
  return recorded.id;
}

async function issueForUpload(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  input: { kind: "activation" | "refresh"; upload: Upload<SignedClaims>; borrowSeconds?: number | undefined },
): Promise<Uploaded<Issued | null>> {
  const now = deps.now();
  const { upload, borrowSeconds } = input;
  const isFloating = await isFloatingPlan(tx, license, "share");
  if (isFloating && borrowSeconds === undefined) {
    throw new AppError(
      "floating_offline_requires_borrow",
      defineMessage("a floating license can only be used without network as a borrow"),
    );
  }
  const { claims, jkt, fingerprint } = upload.verified;
  const { actor } = upload.uploader;
  const signedAt = acceptedAt(fromNumericDate(claims.iat), now);
  const isNewer = (previous: { lastSignatureAt: Date | null } | null) =>
    !previous?.lastSignatureAt || previous.lastSignatureAt <= signedAt;
  const reporting = await reportingOf(tx, license.vendorId, license.productId);
  const upserted = await upsertActivation(deps, tx, license, {
    jkt,
    claims,
    actor,
    by: "offline",
    valuesFor: async (previous) => {
      if (!isNewer(previous)) {
        return { isOffline: true };
      }
      return {
        isOffline: true,
        lastSeenAt: laterOf(previous?.lastSeenAt ?? null, signedAt),
        lastSignatureAt: signedAt,
        ...(claims.version === undefined ? {} : { version: claims.version }),
        ...(claims.labels === undefined || !reporting.labelsReporting ? {} : { labels: claims.labels }),
        ...(claims.hostname === undefined || !reporting.hostnameReporting ? {} : { hostname: claims.hostname }),
      };
    },
  });
  if (upserted.kind === "conflict") {
    const offlineRequestId = await recordUpload(deps, tx, license, {
      kind: input.kind,
      upload,
      result: { error: "epoch_conflict" },
    });
    return { offlineRequestId, result: null };
  }
  const { activation, previous } = upserted;
  const pending =
    claims.usage && Object.keys(claims.usage).length > 0 && isNewer(previous)
      ? await recordUsageReport(tx, instanceActor(activation), license, {
          vendorId: activation.vendorId,
          productId: activation.productId,
          mode: activation.mode,
          activationId: activation.id,
          reportedAt: signedAt,
          receivedAt: now,
          source: "offline",
          usage: claims.usage,
          version: claims.version ?? null,
        })
      : null;
  const issued = isFloating
    ? (
        await holdLease(deps, tx, {
          activation,
          license,
          operation: "borrow",
          seconds: borrowSeconds,
          channel: "offline",
          req: fingerprint,
        })
      ).issued
    : await issueActivationDocument(deps, tx, activation, license, { channel: "offline", req: fingerprint });
  await recordEvent(tx, actor, {
    action: input.kind === "activation" ? "activation.offline_issued" : "activation.offline_refreshed",
    ...licenseEventBase(license, now),
    data: { activationId: activation.id, licenseId: license.id, epoch: activation.epoch, jti: issued.jti },
  });
  const offlineRequestId = await recordUpload(deps, tx, license, {
    kind: input.kind,
    upload,
    result: { activationId: activation.id, jti: issued.jti },
  });
  return {
    offlineRequestId,
    result: {
      activationId: activation.id,
      bundle: issued.bundle,
      renewAfter: issued.renewAfter.toISOString(),
      isCreated: previous === null,
    },
    pending,
  };
}

export function epochConflict() {
  return new AppError(
    "epoch_conflict",
    defineMessage("this instance is active with another epoch; ask the customer for a request with takeover"),
  );
}

function issuedOrConflict(issued: Issued | null): Issued {
  if (!issued) {
    throw epochConflict();
  }
  return issued;
}

export async function activateUploaded(
  deps: Deps,
  tx: Tx,
  owned: LicenseRow,
  input: { uploader: Uploader; text: string } & OfflineIssue,
): Promise<Uploaded<Issued | null>> {
  const verified = await verifiedUpload(deps, tx, { vendorId: owned.vendorId, text: input.text }, (token, now) =>
    verifyActivationRequest(token, {
      product: owned.productId,
      mode: owned.mode === "live" ? "live" : "test",
      channel: "file",
      now,
    }),
  );
  const keyHash = verified.claims.lkh === undefined ? null : hashLicenseKeyLkh(verified.claims.lkh);
  const isOwnKey = keyHash !== null && (await isCurrentKey(tx, owned, keyHash));
  if (!isOwnKey) {
    throw licenseMismatch();
  }
  await assertProductAccepts(tx, owned);
  const license = await licenseForDocument(tx, { ...owned, licenseId: owned.id }, "update");
  await assertNotManagedByTrial(tx, license);
  await assertTrialInstance(tx, license, verified.jkt);
  assertLicenseServes(license, deps.now());
  await claimUpload(tx, verified);
  return issueForUpload(deps, tx, license, {
    kind: "activation",
    upload: { uploader: input.uploader, verified },
    borrowSeconds: input.borrowSeconds,
  });
}

export async function activateOffline(
  deps: Deps,
  principal: Principal,
  licenseId: string,
  input: { text: string } & OfflineIssue,
) {
  const uploaded = await deps.db.transaction(async (tx) =>
    activateUploaded(deps, tx, await ownedLicense(tx, principal, licenseId), {
      ...input,
      uploader: uploaderOf(principal),
    }),
  );
  await evaluateReportedLimits(deps, uploaded.pending);
  const { isCreated, ...body } = issuedOrConflict(uploaded.result);
  return { isCreated, body };
}

type TargetVerifier<Claims> = (
  token: string,
  options: { product: string; channel: "file"; now: number },
) => Promise<VerifiedRequest<Claims>>;

type TargetClaims = { iat: number; sub: string };

async function verifiedTarget<Claims extends TargetClaims>(
  deps: Deps,
  tx: Tx,
  input: { scope: Pick<LicenseRow, "vendorId" | "productId">; licenseId: string; text: string },
  verify: TargetVerifier<Claims>,
) {
  const verified = await verifiedUpload(deps, tx, { vendorId: input.scope.vendorId, text: input.text }, (token, now) =>
    verify(token, { product: input.scope.productId, channel: "file", now }),
  );
  if (verified.claims.sub !== input.licenseId) {
    throw licenseMismatch();
  }
  return verified;
}

async function targetLicense(tx: Tx, scope: { vendorId: string; productId: string; mode: string; licenseId: string }) {
  const license = await licenseForDocument(tx, scope, "update");
  await assertNotManagedByTrial(tx, license);
  return license;
}

async function uploadedFor<Claims extends TargetClaims>(
  deps: Deps,
  tx: Tx,
  input: { principal: Principal; activationId: string; text: string },
  verify: TargetVerifier<Claims>,
) {
  const owned = await ownedActivation(tx, input.principal, input.activationId);
  const verified = await verifiedTarget(
    deps,
    tx,
    { scope: owned, licenseId: owned.licenseId, text: input.text },
    verify,
  );
  if (verified.jkt !== owned.instanceJkt) {
    throw new AppError("instance_mismatch", defineMessage("the offline request was made by another instance"));
  }
  return { owned, verified, license: await targetLicense(tx, owned) };
}

async function refreshVerified(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  upload: Upload<RefreshRequestClaims>,
  issue: OfflineIssue = {},
): Promise<Uploaded<Issued | null>> {
  assertLicenseServes(license, deps.now());
  if (!(await liveActivationOf(tx, license, upload.verified.jkt))) {
    throw noBundle();
  }
  await claimUpload(tx, upload.verified);
  return issueForUpload(deps, tx, license, { kind: "refresh", upload, borrowSeconds: issue.borrowSeconds });
}

async function deactivateVerified(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  upload: Upload<{ iat: number; epoch: number }>,
): Promise<Uploaded<ActivationRow | null>> {
  await claimUpload(tx, upload.verified);
  const live = await liveActivationOf(tx, license, upload.verified.jkt);
  if (!live || live.epoch !== upload.verified.claims.epoch) {
    const offlineRequestId = await recordUpload(deps, tx, license, {
      kind: "deactivation",
      upload,
      result: { deactivated: false },
    });
    return { offlineRequestId, result: null };
  }
  const updated = await deactivateActivation(tx, live, {
    actor: upload.uploader.actor,
    via: "offline",
    at: deps.now(),
  });
  const offlineRequestId = await recordUpload(deps, tx, license, {
    kind: "deactivation",
    upload,
    result: {
      activationId: live.id,
      deactivated: true,
      signedAt: acceptedAt(fromNumericDate(upload.verified.claims.iat), deps.now()).toISOString(),
    },
  });
  return { offlineRequestId, result: updated ?? live };
}

export async function refreshUploaded(
  deps: Deps,
  tx: Tx,
  owned: LicenseRow,
  input: { uploader: Uploader; text: string } & OfflineIssue,
): Promise<Uploaded<Issued | null>> {
  const scope = { ...owned, licenseId: owned.id };
  const verified = await verifiedTarget(
    deps,
    tx,
    { scope, licenseId: owned.id, text: input.text },
    verifyRefreshRequest,
  );
  const license = await targetLicense(tx, scope);
  return refreshVerified(
    deps,
    tx,
    license,
    { uploader: input.uploader, verified },
    { borrowSeconds: input.borrowSeconds },
  );
}

export async function deactivateUploaded(
  deps: Deps,
  tx: Tx,
  owned: LicenseRow,
  input: { uploader: Uploader; text: string },
): Promise<Uploaded<ActivationRow | null>> {
  const scope = { ...owned, licenseId: owned.id };
  const verified = await verifiedTarget(
    deps,
    tx,
    { scope, licenseId: owned.id, text: input.text },
    verifyDeactivationRequest,
  );
  const license = await targetLicense(tx, scope);
  return deactivateVerified(deps, tx, license, { uploader: input.uploader, verified });
}

export async function refreshOffline(
  deps: Deps,
  principal: Principal,
  activationId: string,
  input: { text: string } & OfflineIssue,
) {
  const { text, ...issue } = input;
  const uploaded = await deps.db.transaction(async (tx) => {
    const { verified, license } = await uploadedFor(deps, tx, { principal, activationId, text }, verifyRefreshRequest);
    return refreshVerified(deps, tx, license, { uploader: uploaderOf(principal), verified }, issue);
  });
  await evaluateReportedLimits(deps, uploaded.pending);
  const { isCreated: _isCreated, ...body } = issuedOrConflict(uploaded.result);
  return body;
}

export async function deactivateOffline(deps: Deps, principal: Principal, activationId: string, text: string) {
  return deps.db.transaction(async (tx) => {
    const { owned, verified, license } = await uploadedFor(
      deps,
      tx,
      { principal, activationId, text },
      verifyDeactivationRequest,
    );
    const uploaded = await deactivateVerified(deps, tx, license, { uploader: uploaderOf(principal), verified });
    return activationView(uploaded.result ?? (await liveActivationOf(tx, license, verified.jkt)) ?? owned);
  });
}

export async function activationBundle(deps: Deps, tx: Tx, activation: ActivationRow) {
  const license = await licenseForDocument(tx, activation, "none");
  if (activation.status !== "active" || !servesLicense(license, deps.now())) {
    throw noBundle();
  }
  const document = await refreshActivationDocument(deps, tx, activation, { channel: "offline" });
  if (!document.bundle) {
    throw noBundle();
  }
  return { activationId: activation.id, bundle: document.bundle };
}

export async function downloadBundle(deps: Deps, principal: Principal, activationId: string) {
  return deps.db.transaction(async (tx) =>
    activationBundle(deps, tx, await ownedActivation(tx, principal, activationId)),
  );
}
