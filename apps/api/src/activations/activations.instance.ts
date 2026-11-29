import type { RefreshReason, ServerStatus } from "@marquekey/contracts/enums";
import { activations } from "@marquekey/db/activations";
import { LICENSE_TYP, NONCE_BYTES, NONCE_WINDOW_SECONDS } from "@marquekey/format/schemas";
import { parseBundle } from "@marquekey/format/sign";
import { addSeconds } from "@marquekey/platform/time";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { areInstancesClosed, closedVendorOfHost } from "../cloud-vendors/cloud-vendors.service.ts";
import { everLeased, isFloatingPlan, liveLeaseOf } from "../enterprise/floating-pool/floating-pool.service.ts";
import { assertClientWaiting } from "../infra/admission.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import { type Deps, type SignedInstance, scopeOf, type Tx } from "../infra/context.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { readVendorSettings, type ValueOf, vendorSetting } from "../infra/settings.ts";
import {
  type IssuedDocument,
  type KnownTerms,
  type LicenseRow,
  licenseForDocument,
  servesLicense,
} from "../licenses/licenses.documents.ts";
import { revocationForBundle } from "../trust/trust.sign.ts";
import { evaluateReportedLimits, type PendingLimits } from "../usage/usage.limits.ts";
import { recordUsageReport } from "../usage/usage.service.ts";
import { type ActivationRow, activationDocumentStatus, refreshActivationDocument } from "./activations.documents.ts";
import { enterPool } from "./activations.leases.ts";
import {
  acceptedAt,
  activationNotFound,
  deactivateActivation,
  type InstanceReport,
  instanceActor,
  instanceRateKey,
  ipKeptFor,
  recordEpochConflict,
  reportingOf,
  serverTimeOf,
} from "./activations.service.ts";

export interface CheckInReport extends InstanceReport {
  usage?: Record<string, number> | undefined;
}

interface CheckInInput {
  report: CheckInReport;
  ip: string;
  signal?: AbortSignal;
}

type CheckInKind = "refresh" | "heartbeat";

const CHECK_IN_SETTINGS = [
  "heartbeat.intervalSeconds",
  "activations.ipRetentionDays",
  "documents.renewAfterFraction",
] as const;

type CheckInSettings = { [K in (typeof CHECK_IN_SETTINGS)[number]]: ValueOf<K> };

interface Verdict {
  serverStatus: ServerStatus;
  reason?: RefreshReason;
  serverEpoch?: number;
  isOwnCopy: boolean;
  documents: "issue" | "resign" | null;
}

const VENDOR_CLOSED: Verdict = { serverStatus: "active", reason: "vendor_closed", isOwnCopy: false, documents: null };

function verdictOf(activation: ActivationRow, license: LicenseRow, epoch: number, now: Date): Verdict {
  if (activation.status === "deactivated") {
    const isRevoked = license.status === "revoked";
    return {
      serverStatus: isRevoked ? "revoked" : "ended",
      reason: isRevoked ? "revoked" : "deactivated",
      isOwnCopy: false,
      documents: isRevoked ? null : "resign",
    };
  }
  if (epoch < activation.epoch) {
    return {
      serverStatus: "revoked",
      reason: "superseded",
      serverEpoch: activation.epoch,
      isOwnCopy: false,
      documents: null,
    };
  }
  if (epoch > activation.epoch) {
    return { serverStatus: "active", reason: "epoch_conflict", isOwnCopy: false, documents: "resign" };
  }
  if (license.status === "revoked") {
    return { serverStatus: "revoked", reason: "revoked", isOwnCopy: true, documents: null };
  }
  if (license.status === "suspended") {
    return {
      serverStatus: "suspended",
      reason: license.suspensionReason ?? "manual",
      isOwnCopy: true,
      documents: "issue",
    };
  }
  if (!servesLicense(license, now)) {
    return { serverStatus: "ended", reason: "contract_ended", isOwnCopy: true, documents: "issue" };
  }
  return { serverStatus: "active", isOwnCopy: true, documents: "issue" };
}

async function closedVerdictOf(tx: Tx, verdict: Verdict, activation: ActivationRow, now: Date): Promise<Verdict> {
  if (!(await areInstancesClosed(tx, activation.vendorId, now))) {
    return verdict;
  }
  return verdict.serverStatus === "revoked" ? { ...verdict, isOwnCopy: false } : VENDOR_CLOSED;
}

interface LeaseVerdict {
  verdict: Verdict;
  activation: ActivationRow;
  license: LicenseRow;
  issued: IssuedDocument | null;
  isFloating?: boolean;
}

async function leaseVerdictOf(
  deps: Deps,
  tx: Tx,
  input: {
    kind: CheckInKind;
    verdict: Verdict;
    activation: ActivationRow;
    license: LicenseRow;
    epoch: number;
    req: string;
  },
): Promise<LeaseVerdict> {
  const { kind, verdict, activation, license } = input;
  const isServing = verdict.documents === "issue" && verdict.serverStatus === "active" && verdict.reason === undefined;
  if (!isServing) {
    return { verdict, activation, license, issued: null };
  }
  const isFloating = await isFloatingPlan(tx, license);
  const kept = { verdict, activation, license, issued: null, isFloating };
  if (!isFloating) {
    return kept;
  }
  const now = deps.now();
  if (await liveLeaseOf(tx, activation, now)) {
    return kept;
  }
  const missing = { ...kept, verdict: { ...verdict, reason: "lease_not_found" as const, documents: null } };
  if (kind !== "refresh" || (await everLeased(tx, activation))) {
    return missing;
  }
  const entry = await enterPool(deps, tx, { activation, req: input.req });
  if (entry.kind === "entered") {
    return { verdict, activation, license, issued: entry.issued };
  }
  if (entry.kind === "kms_unavailable") {
    return { ...kept, verdict: { ...verdict, documents: null } };
  }
  if (entry.kind === "stale") {
    const fresh = verdictOf(entry.activation, entry.license, input.epoch, now);
    return {
      verdict: await closedVerdictOf(tx, fresh, entry.activation, now),
      activation: entry.activation,
      license: entry.license,
      issued: null,
    };
  }
  return missing;
}

function revocationInBundle(bundle: string): string | null {
  return parseBundle(bundle, LICENSE_TYP).revocation ?? null;
}

async function revocationOf(tx: Tx, activation: ActivationRow): Promise<string | null> {
  return activation.bundle === null ? null : revocationForBundle(tx, scopeOf(activation), activation.bundle);
}

async function recordCheckIn(
  deps: Deps,
  tx: Tx,
  signed: SignedInstance,
  input: {
    activation: ActivationRow;
    license: LicenseRow;
    report: CheckInReport;
    ip: string;
    settings: CheckInSettings;
  },
): Promise<PendingLimits | null> {
  const { activation, report } = input;
  const reporting = await reportingOf(tx, activation.vendorId, activation.productId);
  const signedAt = acceptedAt(signed.signedAt, deps.now());
  const [seen] = await tx
    .update(activations)
    .set({
      ...(report.version === undefined ? {} : { version: report.version }),
      ...(report.labels === undefined || !reporting.labelsReporting ? {} : { labels: report.labels }),
      isOffline: false,
      lastSeenAt: deps.now(),
      lastIpTruncated: ipKeptFor(input.settings["activations.ipRetentionDays"], input.ip),
      lastSignatureAt: signedAt,
    })
    .where(
      and(
        eq(activations.vendorId, activation.vendorId),
        eq(activations.id, activation.id),
        or(isNull(activations.lastSignatureAt), lte(activations.lastSignatureAt, signedAt)),
      ),
    )
    .returning({ id: activations.id });
  if (!seen || !report.usage || Object.keys(report.usage).length === 0) {
    return null;
  }
  return recordUsageReport(tx, instanceActor(activation), input.license, {
    vendorId: activation.vendorId,
    productId: activation.productId,
    mode: activation.mode,
    activationId: activation.id,
    reportedAt: signedAt,
    receivedAt: deps.now(),
    source: "online",
    usage: report.usage,
    version: report.version ?? null,
  });
}

async function checkIn(deps: Deps, kind: CheckInKind, signed: SignedInstance, input: CheckInInput) {
  const now = deps.now();
  const window = await perMinute(deps.db, "rateLimit.refreshPerActivationPerMinute");
  await enforceRateLimit(deps.db, await instanceRateKey(deps, signed, kind), window, now);
  assertClientWaiting(input.signal);
  const { response, pending } = await deps.db.transaction(async (tx) => {
    const [activation] = await tx
      .select()
      .from(activations)
      .where(and(eq(activations.vendorId, signed.vendorId), eq(activations.id, signed.activationId)));
    if (!activation) {
      throw activationNotFound();
    }
    const settings = await readVendorSettings(tx, activation.vendorId, CHECK_IN_SETTINGS);
    const read = await licenseForDocument(tx, activation, "none");
    const checked = await leaseVerdictOf(deps, tx, {
      kind,
      verdict: await closedVerdictOf(tx, verdictOf(activation, read, signed.epoch, now), activation, now),
      activation,
      license: read,
      epoch: signed.epoch,
      req: signed.fingerprint,
    });
    const { verdict, license, activation: current } = checked;
    if (verdict.reason === "epoch_conflict") {
      await recordEpochConflict(tx, current, {
        actor: instanceActor(activation),
        epoch: signed.epoch,
        takeover: false,
        at: now,
      });
    }
    const document = await documentOf(deps, tx, {
      kind,
      checked,
      signed,
      version: input.report.version,
      renewAfterFraction: settings["documents.renewAfterFraction"],
    });
    const recorded = verdict.isOwnCopy
      ? await recordCheckIn(deps, tx, signed, {
          activation: current,
          license,
          report: input.report,
          ip: input.ip,
          settings,
        })
      : null;
    const pending = recorded && document?.known ? { ...recorded, known: document.known } : recorded;
    const next = addSeconds(now, settings["heartbeat.intervalSeconds"]);
    const renewAfter = document?.renewAfter && document.renewAfter < next ? document.renewAfter : next;
    const revocation =
      document?.changed && document.bundle
        ? revocationInBundle(document.bundle)
        : await revocationOf(tx, { ...current, bundle: document?.bundle ?? current.bundle });
    const response = {
      serverStatus: verdict.serverStatus,
      ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
      ...(document?.bundle ? { bundle: document.bundle } : {}),
      changed: document?.changed ?? false,
      renewAfter: renewAfter.toISOString(),
      ...serverTimeOf(now),
      ...(verdict.serverEpoch === undefined ? {} : { serverEpoch: verdict.serverEpoch }),
      ...(revocation === null ? {} : { revocation }),
    };
    return { response, pending };
  });
  await evaluateReportedLimits(deps, pending);
  return response;
}

interface CheckInDocument {
  changed: boolean;
  bundle: string | null;
  renewAfter: Date | null;
  known?: KnownTerms | undefined;
}

async function documentOf(
  deps: Deps,
  tx: Tx,
  input: {
    kind: CheckInKind;
    checked: LeaseVerdict;
    signed: SignedInstance;
    version: string | undefined;
    renewAfterFraction: number;
  },
): Promise<CheckInDocument | null> {
  const { kind, checked, signed } = input;
  const { verdict, activation, license, issued } = checked;
  if (issued) {
    return { changed: true, bundle: issued.bundle, renewAfter: issued.renewAfter, known: issued.known };
  }
  if (verdict.documents === null) {
    return null;
  }
  const version = verdict.isOwnCopy ? input.version : undefined;
  const options = {
    resignOnly: verdict.documents === "resign",
    renewAfterFraction: input.renewAfterFraction,
    ...(checked.isFloating === undefined ? {} : { isFloating: checked.isFloating }),
    ...(version === undefined ? {} : { version }),
  };
  if (kind === "refresh") {
    return refreshActivationDocument(deps, tx, activation, { req: signed.fingerprint, ...options }, license);
  }
  const status = await activationDocumentStatus(deps, tx, activation, license, options);
  return { changed: status.change !== null, bundle: null, renewAfter: status.renewAfter, known: status.known };
}

const CHECK_IN_PATHS: ReadonlySet<string> = new Set(["/v1/instance/refresh", "/v1/instance/heartbeat"]);

export async function closedVendorCheckIn(deps: Deps, path: string, hostname: string) {
  if (!CHECK_IN_PATHS.has(path)) {
    return null;
  }
  const now = deps.now();
  const vendorId = await closedVendorOfHost(deps.db, hostname, now);
  if (vendorId === null) {
    return null;
  }
  const interval = await vendorSetting(deps.db, vendorId, "heartbeat.intervalSeconds");
  return {
    serverStatus: VENDOR_CLOSED.serverStatus,
    reason: "vendor_closed" as const,
    changed: false,
    renewAfter: addSeconds(now, interval).toISOString(),
    ...serverTimeOf(now),
  };
}

export function refreshInstance(deps: Deps, signed: SignedInstance, input: CheckInInput) {
  return checkIn(deps, "refresh", signed, input);
}

export async function heartbeatInstance(deps: Deps, signed: SignedInstance, input: CheckInInput) {
  const { bundle: _bundle, ...response } = await checkIn(deps, "heartbeat", signed, input);
  return response;
}

export async function deactivateInstance(deps: Deps, signed: SignedInstance) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const license = await licenseForDocument(tx, signed, "update");
    const [activation] = await tx
      .select()
      .from(activations)
      .where(and(eq(activations.vendorId, license.vendorId), eq(activations.id, signed.activationId)));
    if (!activation || activation.status === "deactivated") {
      return { deactivatedAt: (activation?.deactivatedAt ?? now).toISOString() };
    }
    if (signed.epoch !== activation.epoch) {
      return { deactivatedAt: now.toISOString() };
    }
    const updated = await deactivateActivation(tx, activation, {
      actor: instanceActor(activation),
      via: "instance",
      at: now,
    });
    return { deactivatedAt: (updated?.deactivatedAt ?? now).toISOString() };
  });
}

export async function issueChallenge(deps: Deps, ip: string) {
  const now = deps.now();
  const window = await perMinute(deps.db, "rateLimit.challengePerIpPerMinute");
  await enforceRateLimit(deps.db, `instance:challenge:${rateLimitAddress(ip)}`, window, now);
  return {
    nonce: deps.randomBytes(NONCE_BYTES).toString("base64url"),
    ...serverTimeOf(now),
    expiresIn: NONCE_WINDOW_SECONDS,
  };
}
