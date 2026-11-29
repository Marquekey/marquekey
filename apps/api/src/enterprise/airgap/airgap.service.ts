import { type BatchRequestLine, type BatchResultLine, batchRequestLineSchema } from "@marquekey/contracts/instance";
import type { OfflineRequestKind } from "@marquekey/db/activations";
import { airgapBatches } from "@marquekey/db/enterprise/airgap";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { requestFingerprint } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { hashLicenseKeyLkh } from "@marquekey/platform/secrets";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  activateUploaded,
  deactivateUploaded,
  licenseMismatch,
  offlineRequestTarget,
  offlineRequestToken,
  refreshUploaded,
  type Uploader,
  uploaderOf,
} from "../../activations/activations.offline.ts";
import { principalActor, recordEvent } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import type { Actor, Deps, Principal, TenantScope, Tx } from "../../infra/context.ts";
import { sha256Hex } from "../../infra/encoding.ts";
import { AppError, failureOf } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { ownedProduct } from "../../infra/products.ts";
import { vendorSetting } from "../../infra/settings.ts";
import { type LicenseRow, licenseForDocument } from "../../licenses/licenses.documents.ts";
import { licenseOfCurrentKey } from "../../licenses/licenses.keys.ts";
import { eventOf, modeOf } from "../../trust/trust.service.ts";
import { evaluateReportedLimits, type PendingLimits } from "../../usage/usage.limits.ts";
import { type ExportingRelay, recordRelayExport, relayFileOf } from "./airgap.relays.ts";

const LINE_ENVELOPE_MAX_CHARACTERS = JSON.stringify({ request: "", borrowSeconds: Number.MAX_SAFE_INTEGER }).length;
const LINE_MAX_CHARACTERS = FORMAT_LIMITS.jwsBytes + LINE_ENVELOPE_MAX_CHARACTERS;
const FILE_LINE = /\r?\n/;

interface BatchLine {
  requestHash: string;
  token: string | null;
  borrowSeconds?: number | undefined;
}

interface LineOutcome {
  bundle: string | null;
  activationId?: string | null | undefined;
  conflict: boolean;
  pending?: PendingLimits | null | undefined;
}

type LineUpload = (token: string, kind: OfflineRequestKind, line: BatchLine) => Promise<LineOutcome>;

interface BatchInput {
  scope: TenantScope;
  actor: Actor;
  uploadedBy: string;
  file: string;
}

const LineValue = z.union([
  z
    .string()
    .min(1)
    .transform((request) => ({ request })),
  batchRequestLineSchema,
]);

const BATCHES_ORDER: Keyset = { sort: airgapBatches.createdAt, id: airgapBatches.id, direction: "desc" };

function parsedLine(text: string): BatchRequestLine | null {
  if (text.length > LINE_MAX_CHARACTERS) {
    return null;
  }
  if (!text.startsWith("{") && !text.startsWith('"')) {
    return text.length > FORMAT_LIMITS.jwsBytes ? null : { request: text };
  }
  try {
    const line = LineValue.safeParse(JSON.parse(text)).data;
    return line === undefined || line.request.length > FORMAT_LIMITS.jwsBytes ? null : line;
  } catch {
    return null;
  }
}

async function hashOf(text: string): Promise<string> {
  return Buffer.from(await requestFingerprint(text), "base64url").toString("hex");
}

async function batchLine(text: string): Promise<BatchLine> {
  const parsed = parsedLine(text);
  const token = parsed ? offlineRequestToken(parsed.request) : null;
  const requestHash = await hashOf(token ?? text);
  return token === null ? { requestHash, token } : { requestHash, token, borrowSeconds: parsed?.borrowSeconds };
}

async function batchLines(deps: Deps, vendorId: string, file: string): Promise<BatchLine[]> {
  const texts = file
    .split(FILE_LINE)
    .map((text) => text.trim())
    .filter((text) => text !== "");
  if (texts.length === 0) {
    throw new AppError("invalid_request", defineMessage("the batch has no requests"));
  }
  if (texts.length > (await vendorSetting(deps.db, vendorId, "airgapped.batchMaxRequests"))) {
    throw new AppError("batch_too_large", defineMessage("the batch has more requests than the vendor allows"));
  }
  const distinct = new Map<string, BatchLine>();
  for (const text of texts) {
    const line = await batchLine(text);
    if (!distinct.has(line.requestHash)) {
      distinct.set(line.requestHash, line);
    }
  }
  return [...distinct.values()];
}

async function settleLimits(deps: Deps, pending: PendingLimits | null | undefined) {
  await evaluateReportedLimits(deps, pending).catch((failure: unknown) =>
    deps.log("airgap.limits_failed", failureOf(failure)),
  );
}

async function entryOfFailure(deps: Deps, requestHash: string, error: unknown): Promise<BatchResultLine> {
  if (error instanceof AppError) {
    await error
      .afterRollback?.(deps)
      .catch((failure: unknown) => deps.log("airgap.after_rollback_failed", failureOf(failure)));
    return { requestHash, ok: false, code: error.code };
  }
  deps.log("airgap.request_failed", failureOf(error));
  return { requestHash, ok: false, code: "internal_error" };
}

async function entryOf(deps: Deps, line: BatchLine, isLicensed: boolean, upload: LineUpload): Promise<BatchResultLine> {
  const { requestHash, token } = line;
  if (token === null) {
    return { requestHash, ok: false, code: "invalid_request" };
  }
  try {
    const { kind } = offlineRequestTarget(token);
    if (kind === "activation" && !isLicensed) {
      return { requestHash, ok: false, code: "feature_not_licensed" };
    }
    const outcome = await upload(token, kind, line);
    await settleLimits(deps, outcome.pending);
    if (outcome.conflict) {
      return { requestHash, ok: false, code: "epoch_conflict" };
    }
    if (outcome.bundle === null) {
      return { requestHash, ok: true };
    }
    const { bundle, activationId } = outcome;
    return { requestHash, ok: true, bundle, ...(activationId ? { activationId } : {}) };
  } catch (error) {
    return entryOfFailure(deps, requestHash, error);
  }
}

async function storeBatch(
  deps: Deps,
  input: BatchInput,
  entries: readonly BatchResultLine[],
  relay: ExportingRelay | null,
) {
  const now = deps.now();
  const id = newId("agb_", now);
  const okCount = entries.filter((entry) => entry.ok).length;
  const counts = { requestCount: entries.length, okCount, errorCount: entries.length - okCount };
  await deps.db.transaction(async (tx) => {
    await tx.insert(airgapBatches).values({
      id,
      ...input.scope,
      direction: "in",
      relayId: relay?.id ?? null,
      ...counts,
      inputSha256: await sha256Hex(input.file),
      result: [...entries],
      uploadedBy: input.uploadedBy,
      createdAt: now,
    });
    if (relay) {
      await recordRelayExport(tx, input.scope, relay);
    }
    await recordEvent(tx, input.actor, {
      action: "airgap.batch_processed",
      ...eventOf(input.scope, now),
      data: { batchId: id, ...counts },
    });
  });
  return { id, productId: input.scope.productId, ...counts, createdAt: now.toISOString() };
}

export async function runBatch(deps: Deps, input: BatchInput, upload: LineUpload) {
  const { requests, relay } = await relayFileOf(deps.db, input.scope, input.file);
  const lines = await batchLines(deps, input.scope.vendorId, requests);
  const isLicensed = (await capabilityStatus(deps, "activations.airgapped", input.scope.vendorId)) === "enabled";
  const entries: BatchResultLine[] = [];
  for (const line of lines) {
    entries.push(await entryOf(deps, line, isLicensed, upload));
  }
  return { batch: await storeBatch(deps, input, entries, relay), entries };
}

type SellerScope = TenantScope & { resellerId: string | null };

async function licenseOfRequest(tx: Tx, scope: SellerScope, token: string): Promise<LicenseRow> {
  const { kind, lkh, sub } = offlineRequestTarget(token);
  if (kind !== "activation") {
    const license = await licenseForDocument(tx, { ...scope, licenseId: sub ?? "" }, "none");
    if (license.resellerId !== scope.resellerId) {
      throw licenseMismatch();
    }
    return license;
  }
  const keyHash = lkh === null ? null : hashLicenseKeyLkh(lkh);
  const license = keyHash === null ? null : await licenseOfCurrentKey(tx, keyHash);
  if (
    license?.vendorId !== scope.vendorId ||
    license.productId !== scope.productId ||
    license.mode !== scope.mode ||
    license.resellerId !== scope.resellerId
  ) {
    throw licenseMismatch();
  }
  return license;
}

async function uploadForVendor(
  deps: Deps,
  tx: Tx,
  scope: SellerScope,
  input: { uploader: Uploader; text: string; kind: OfflineRequestKind; borrowSeconds?: number | undefined },
): Promise<LineOutcome> {
  const { kind, ...upload } = input;
  const license = await licenseOfRequest(tx, scope, input.text);
  if (kind === "deactivation") {
    await deactivateUploaded(deps, tx, license, upload);
    return { bundle: null, conflict: false };
  }
  const uploaded =
    kind === "activation"
      ? await activateUploaded(deps, tx, license, upload)
      : await refreshUploaded(deps, tx, license, upload);
  const { result } = uploaded;
  return {
    bundle: result?.bundle ?? null,
    activationId: result?.activationId,
    conflict: result === null,
    pending: uploaded.pending,
  };
}

export async function createBatch(deps: Deps, principal: Principal, input: { productId: string; file: string }) {
  const product = await ownedProduct(deps.db, principal, input.productId);
  const scope = { vendorId: principal.vendorId, productId: product.id, mode: principal.mode };
  await modeOf(deps.db, scope, "none");
  const uploader = uploaderOf(principal);
  const { batch } = await runBatch(
    deps,
    { scope, actor: principalActor(principal), uploadedBy: uploader.uploadedBy, file: input.file },
    (text, kind, { borrowSeconds }) =>
      deps.db.transaction((tx) =>
        uploadForVendor(
          deps,
          tx,
          { ...scope, resellerId: principal.resellerId },
          { uploader, text, kind, borrowSeconds },
        ),
      ),
  );
  return batch;
}

function visibleBatches(principal: Principal) {
  const ids = principal.productIds;
  return and(
    eq(airgapBatches.vendorId, principal.vendorId),
    eq(airgapBatches.mode, principal.mode),
    ids ? inArray(airgapBatches.productId, [...ids]) : undefined,
  );
}

export async function listBatches(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "agb_");
  const rows = await deps.db
    .select({
      id: airgapBatches.id,
      productId: airgapBatches.productId,
      requestCount: airgapBatches.requestCount,
      okCount: airgapBatches.okCount,
      errorCount: airgapBatches.errorCount,
      createdAt: airgapBatches.createdAt,
    })
    .from(airgapBatches)
    .where(
      and(
        visibleBatches(principal),
        request.productId === undefined ? undefined : eq(airgapBatches.productId, request.productId),
        afterPosition(window, BATCHES_ORDER),
      ),
    )
    .orderBy(...orderOf(BATCHES_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => ({ ...row, createdAt: row.createdAt.toISOString() }),
  );
}

export function batchOutput(entries: readonly unknown[]): string {
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

export async function batchResult(deps: Deps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select({ result: airgapBatches.result })
    .from(airgapBatches)
    .where(and(visibleBatches(principal), eq(airgapBatches.id, id)));
  if (!row) {
    throw new AppError("not_found", defineMessage("batch not found"));
  }
  return batchOutput(row.result);
}
