import type { OfflineRequestKind } from "@marquekey/db/activations";
import { portalOfflineUploads } from "@marquekey/db/portal";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import {
  activateUploaded,
  deactivateUploaded,
  epochConflict,
  type OfflineIssue,
  offlineRequestKind,
  offlineRequestToken,
  refreshUploaded,
  type Uploaded,
  type Uploader,
} from "../activations/activations.offline.ts";
import { assertInstanceChannelOpen } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { batchOutput, runBatch } from "../enterprise/airgap/airgap.service.ts";
import { type Deps, scopeOf, type Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { evaluateReportedLimits } from "../usage/usage.limits.ts";
import { type LicenseRowWith, managedLicense, type PortalRequest } from "./portal.service.ts";

type IssuedBundle = { activationId: string; bundle: string; renewAfter: string } | null;

interface Outcome {
  activationId: string | null;
  bundle: string | null;
  renewAfter: string | null;
}

export function assertOfflineIncluded(row: Pick<LicenseRowWith, "commercial" | "allowsOffline">) {
  if (row.commercial.channel === "store" && row.allowsOffline !== true) {
    throw new AppError(
      "offline_not_included",
      defineMessage("this license does not include activation without network"),
    );
  }
}

async function uploadOf(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  input: { kind: OfflineRequestKind; uploader: Uploader; text: string } & OfflineIssue,
): Promise<Uploaded<Outcome & { conflict: boolean }>> {
  const upload = { uploader: input.uploader, text: input.text, borrowSeconds: input.borrowSeconds };
  if (input.kind === "deactivation") {
    const { offlineRequestId, result } = await deactivateUploaded(deps, tx, license, upload);
    return {
      offlineRequestId,
      result: { activationId: result?.id ?? null, bundle: null, renewAfter: null, conflict: false },
    };
  }
  await assertInstanceChannelOpen(
    tx,
    license.vendorId,
    deps.now(),
    input.kind === "activation" ? "activate" : "refresh",
  );
  const uploaded =
    input.kind === "activation"
      ? await activateUploaded(deps, tx, license, upload)
      : await refreshUploaded(deps, tx, license, upload);
  const issued: IssuedBundle = uploaded.result;
  return {
    offlineRequestId: uploaded.offlineRequestId,
    result: {
      activationId: issued?.activationId ?? null,
      bundle: issued?.bundle ?? null,
      renewAfter: issued?.renewAfter ?? null,
      conflict: issued === null,
    },
    pending: uploaded.pending ?? null,
  };
}

export function assertPortalOffline(row: Pick<LicenseRowWith, "portalEnabled" | "portalOfflineEnabled">) {
  if (!(row.portalEnabled && row.portalOfflineEnabled)) {
    throw new AppError("portal_disabled", defineMessage("activation without network is not available in the portal"));
  }
}

export interface OfflineManager {
  license: LicenseRow;
  buyer: { id: string };
}

export async function offlineManager(deps: Deps, request: PortalRequest, licenseId: string): Promise<OfflineManager> {
  const { row, buyer } = await managedLicense(deps, request, licenseId);
  assertPortalOffline(row);
  assertOfflineIncluded(row);
  const max = await instanceSetting(deps.db, "portal.offlineUploadsPerCustomerPerHour");
  await enforceRateLimit(deps.db, `portal:offline:${buyer.id}`, { max, seconds: 3600 }, deps.now());
  return { license: row.license, buyer };
}

export function recordedPortalUpload(deps: Deps, manager: OfflineManager, token: string, issue: OfflineIssue = {}) {
  const { license, buyer } = manager;
  const kind = offlineRequestKind(token);
  const actor = { type: "store_customer", id: buyer.id } as const;
  return deps.db.transaction(async (tx) => {
    const done = await uploadOf(deps, tx, license, {
      kind,
      uploader: { actor, uploadedBy: buyer.id },
      text: token,
      borrowSeconds: issue.borrowSeconds,
    });
    const now = deps.now();
    const uploadId = newId("pou_", now);
    await tx.insert(portalOfflineUploads).values({
      id: uploadId,
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      storeCustomerId: buyer.id,
      offlineRequestId: done.offlineRequestId,
      kind,
    });
    await recordEvent(tx, actor, {
      action: "portal.offline_uploaded",
      ...licenseEventBase(license, now),
      data: {
        uploadId,
        storeCustomerId: buyer.id,
        kind,
        offlineRequestId: done.offlineRequestId,
        activationId: done.result.activationId,
      },
    });
    return done;
  });
}

export async function uploadPortalOffline(deps: Deps, request: PortalRequest, licenseId: string, text: string) {
  const manager = await offlineManager(deps, request, licenseId);
  const token = await offlineRequestToken(text);
  const kind = offlineRequestKind(token);
  const uploaded = await recordedPortalUpload(deps, manager, token);
  await evaluateReportedLimits(deps, uploaded.pending);
  const { conflict, ...outcome } = uploaded.result;
  if (conflict) {
    throw epochConflict();
  }
  return { kind, ...outcome };
}

export async function createPortalBatch(deps: Deps, request: PortalRequest, licenseId: string, file: string) {
  const manager = await offlineManager(deps, request, licenseId);
  const { license, buyer } = manager;
  const { batch, entries } = await runBatch(
    deps,
    {
      scope: scopeOf(license),
      actor: { type: "store_customer", id: buyer.id },
      uploadedBy: buyer.id,
      file,
    },
    async (token, _kind, { borrowSeconds }) => {
      const uploaded = await recordedPortalUpload(deps, manager, token, { borrowSeconds });
      const { bundle, activationId, conflict } = uploaded.result;
      return { bundle, activationId, conflict, pending: uploaded.pending };
    },
  );
  return { ...batch, output: batchOutput(entries) };
}
