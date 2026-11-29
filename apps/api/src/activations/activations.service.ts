import { activations, instanceChallenges } from "@marquekey/db/activations";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenseOverrides, licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { trials } from "@marquekey/db/trials";
import { NONCE_WINDOW_SECONDS } from "@marquekey/format/schemas";
import {
  type CompositeJwk,
  FormatError,
  RequestError,
  type RequestErrorCode,
  type VerifierError,
} from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addSeconds, fromNumericDate, numericDate, SECONDS, secondsBefore } from "@marquekey/platform/time";
import { and, asc, countDistinct, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { hasEvent, recordEvent } from "../audit/audit.service.ts";
import {
  areInstancesBlocked,
  areInstancesClosed,
  movedToOf,
  vendorSuspended,
} from "../cloud-vendors/cloud-vendors.service.ts";
import { customerName } from "../customers/customers.service.ts";
import { licenseMailContext, managersOf, sendCustomerMail } from "../emails/emails.customer.ts";
import { releaseActivationLeases } from "../enterprise/floating-pool/floating-pool.service.ts";
import { truncatedIp } from "../infra/client-ip.ts";
import {
  type Actor,
  type BaseDeps,
  type Deps,
  type Principal,
  type SignedInstance,
  scopeOf,
  type Tx,
} from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { isUnderVendorHostDomain, vendorOfWebHost } from "../infra/host-routing.ts";
import { assertProductWritable } from "../infra/products.ts";
import { resellerMatches } from "../infra/scope.ts";
import { vendorSetting } from "../infra/settings.ts";
import { type LicenseRow, licenseForDocument, termsMissing } from "../licenses/licenses.documents.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { measureFirstVerify } from "../onboarding/onboarding.first-verify.ts";
import { hostServes } from "../product-hosts/product-hosts.service.ts";
import { signerMaxActivations } from "../trust/trust.sign.ts";
import type { ActivationRow } from "./activations.documents.ts";

const TAKEOVER_WINDOW_SECONDS = SECONDS.day;

type Db = BaseDeps["db"];

export type DeactivationVia = "instance" | "offline" | "lost" | "takeover" | "license_revoked";

export interface InstanceReport {
  hostname?: string | undefined;
  version?: string | undefined;
  labels?: Record<string, string> | undefined;
}

export interface Reporting {
  hostnameReporting: boolean;
  labelsReporting: boolean;
}

export function serverTimeOf(now: Date) {
  return { serverTime: now.toISOString() };
}

export function acceptedAt(signedAt: Date, now: Date): Date {
  return signedAt < now ? signedAt : now;
}

export function laterOf(stored: Date | null, at: Date): Date {
  return stored !== null && stored > at ? stored : at;
}

function clockSkew(now: Date) {
  return new AppError(
    "clock_skew",
    defineMessage("the time of the request is too far from the clock of the server"),
    {},
    serverTimeOf(now),
  );
}

const REQUEST_REJECTIONS: Partial<Record<RequestErrorCode, (now: Date) => AppError>> = {
  clock_skew: clockSkew,
  expired_request: clockSkew,
  replayed_request: (now) =>
    new AppError("replayed_request", defineMessage("this request was already received"), {}, serverTimeOf(now)),
};

const FORMAT_REJECTIONS: Partial<Record<VerifierError, (now: Date) => AppError>> = {
  bad_signature: (now) =>
    new AppError(
      "invalid_signature",
      defineMessage("the signature of the request is not valid"),
      {},
      serverTimeOf(now),
    ),
  wrong_audience: () => new AppError("unknown_product", defineMessage("the request is for another product")),
  mode_mismatch: () => new AppError("mode_mismatch", defineMessage("the request is for another mode")),
};

export function rejectedRequest(error: unknown, now: Date): Error {
  const isRequestError = error instanceof RequestError || error instanceof FormatError;
  if (!isRequestError) {
    return error instanceof Error ? error : new Error(String(error));
  }
  const reject = error instanceof RequestError ? REQUEST_REJECTIONS[error.code] : FORMAT_REJECTIONS[error.code];
  return (
    reject?.(now) ??
    new AppError("invalid_request", defineMessage("the signed request is not valid: {cause}"), { cause: error.code })
  );
}

export function activationNotFound() {
  return new AppError("activation_not_found", defineMessage("there is no activation of this instance"));
}

export async function assertInstanceChannelOpen(
  db: Db | Tx,
  vendorId: string,
  now: Date,
  operation: "activate" | "refresh",
) {
  if (await areInstancesBlocked(db, vendorId)) {
    throw vendorSuspended();
  }
  const movedTo = operation === "activate" ? await movedToOf(db, vendorId) : null;
  if (movedTo !== null) {
    throw new AppError("vendor_moved", defineMessage("this vendor moved to {url}"), { url: movedTo }, { url: movedTo });
  }
  if (await areInstancesClosed(db, vendorId, now)) {
    throw activationNotFound();
  }
}

async function eventOf(tx: Tx, row: ActivationRow, at: Date) {
  return licenseEventBase(await licenseForDocument(tx, row, "none"), at);
}

export function instanceActor(row: Pick<ActivationRow, "instanceJkt">): Actor {
  return { type: "instance", id: row.instanceJkt };
}

export function instanceJwkOf(row: Pick<ActivationRow, "instancePublicKey">): CompositeJwk {
  return { kty: "AKP", alg: "mldsa65-ed25519", pub: row.instancePublicKey };
}

export async function activationOfInstance(db: Db, licenseId: string, instanceJkt: string) {
  const [row] = await db
    .select()
    .from(activations)
    .where(and(eq(activations.licenseId, licenseId), eq(activations.instanceJkt, instanceJkt)))
    .orderBy(asc(sql`${activations.status} = 'deactivated'`), desc(activations.deactivatedAt))
    .limit(1);
  return row ?? null;
}

export async function liveActivationOf(tx: Tx, license: LicenseRow, instanceJkt: string) {
  const [row] = await tx
    .select()
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, license.vendorId),
        eq(activations.productId, license.productId),
        eq(activations.mode, license.mode),
        eq(activations.licenseId, license.id),
        eq(activations.instanceJkt, instanceJkt),
        ne(activations.status, "deactivated"),
      ),
    );
  return row ?? null;
}

export async function claimInstanceNonce(deps: Pick<Deps, "db" | "now">, instanceJkt: string, nonce: string) {
  const [claimed] = await deps.db
    .insert(instanceChallenges)
    .values({ instanceJkt, kind: "nonce", value: nonce, expiresAt: addSeconds(deps.now(), NONCE_WINDOW_SECONDS) })
    .onConflictDoNothing()
    .returning({ value: instanceChallenges.value });
  if (!claimed) {
    throw new AppError(
      "replayed_request",
      defineMessage("this nonce was already used by this instance"),
      {},
      {
        serverTime: deps.now().toISOString(),
      },
    );
  }
}

async function trialBindingOf(
  db: Db | Tx,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">,
): Promise<{ source: string; instanceJkt: string | null } | null> {
  const [row] = await db
    .select({ source: trials.source, instanceJkt: trials.instanceJkt })
    .from(trials)
    .innerJoin(
      licenseCommercial,
      and(
        eq(licenseCommercial.vendorId, trials.vendorId),
        eq(licenseCommercial.productId, trials.productId),
        eq(licenseCommercial.mode, trials.mode),
        eq(licenseCommercial.licenseId, trials.licenseId),
      ),
    )
    .where(
      and(
        eq(trials.vendorId, license.vendorId),
        eq(trials.productId, license.productId),
        eq(trials.mode, license.mode),
        eq(trials.licenseId, license.id),
        eq(licenseCommercial.channel, "trial"),
      ),
    );
  return row ?? null;
}

export async function managedByTrialIds(
  db: Db | Tx,
  scope: { vendorId: string; mode: string },
  licenses: readonly { productId: string; id: string }[],
): Promise<Set<string>> {
  if (licenses.length === 0) {
    return new Set();
  }
  const rows = await db
    .select({ licenseId: trials.licenseId })
    .from(trials)
    .innerJoin(
      licenseCommercial,
      and(
        eq(licenseCommercial.vendorId, trials.vendorId),
        eq(licenseCommercial.productId, trials.productId),
        eq(licenseCommercial.mode, trials.mode),
        eq(licenseCommercial.licenseId, trials.licenseId),
      ),
    )
    .where(
      and(
        eq(trials.vendorId, scope.vendorId),
        inArray(trials.productId, [...new Set(licenses.map((license) => license.productId))]),
        eq(trials.mode, scope.mode),
        inArray(
          trials.licenseId,
          licenses.map((license) => license.id),
        ),
        eq(trials.source, "instance"),
        eq(licenseCommercial.channel, "trial"),
      ),
    );
  return new Set(rows.map((row) => row.licenseId));
}

export async function assertTrialInstance(
  db: Db | Tx,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">,
  jkt: string,
) {
  const trial = await trialBindingOf(db, license);
  if (trial?.instanceJkt && trial.instanceJkt !== jkt) {
    throw new AppError("trial_instance_mismatch", defineMessage("this trial key was requested by another instance"));
  }
}

export async function assertNotManagedByTrial(
  db: Db | Tx,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">,
) {
  const trial = await trialBindingOf(db, license);
  if (trial?.source === "instance") {
    throw new AppError("managed_by_trial", defineMessage("a trial started from the product only works online"));
  }
}

export function ipKeptFor(days: number, ip: string): string | null {
  return days === 0 ? null : truncatedIp(ip);
}

export async function storedIp(db: Db, vendorId: string, ip: string): Promise<string | null> {
  return ipKeptFor(await vendorSetting(db, vendorId, "activations.ipRetentionDays"), ip);
}

export function reportOf(input: InstanceReport, reporting: Reporting) {
  return {
    hostname: reporting.hostnameReporting ? (input.hostname ?? null) : null,
    labels: reporting.labelsReporting ? (input.labels ?? null) : null,
    version: input.version ?? null,
  };
}

export async function reportingOf(db: Db, vendorId: string, productId: string): Promise<Reporting> {
  const [row] = await db
    .select({ hostnameReporting: products.hostnameReporting, labelsReporting: products.labelsReporting })
    .from(products)
    .where(and(eq(products.vendorId, vendorId), eq(products.id, productId)));
  if (!row) {
    throw termsMissing();
  }
  return row;
}

type EpochVerdict = "same" | "takeover" | "conflict";

function epochVerdict(
  existing: Pick<ActivationRow, "epoch" | "lastRequestAt">,
  claims: { epoch: number; takeover: boolean; iat: number },
): EpochVerdict {
  const lastIat = existing.lastRequestAt === null ? -1 : numericDate(existing.lastRequestAt);
  if (!claims.takeover && claims.epoch === existing.epoch) {
    return "same";
  }
  return claims.takeover && claims.epoch > existing.epoch && claims.iat > lastIat ? "takeover" : "conflict";
}

export async function placeRules(tx: Tx, license: LicenseRow) {
  const [plan] = await tx
    .select({
      maxActivations: plans.maxActivations,
      holdsPlace: plans.holdsPlaceUntilExpiry,
      licensingModel: plans.licensingModel,
    })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, license.vendorId),
        eq(plans.productId, license.productId),
        eq(plans.mode, license.mode),
        eq(plans.id, license.planId),
      ),
    );
  const [override] = await tx
    .select({ maxActivations: licenseOverrides.maxActivations })
    .from(licenseOverrides)
    .where(
      and(
        eq(licenseOverrides.vendorId, license.vendorId),
        eq(licenseOverrides.productId, license.productId),
        eq(licenseOverrides.mode, license.mode),
        eq(licenseOverrides.licenseId, license.id),
      ),
    );
  if (!plan) {
    throw termsMissing();
  }
  const granted = override?.maxActivations ?? plan.maxActivations;
  return {
    maxActivations: Math.min(granted, license.scheduledMaxActivations ?? Number.POSITIVE_INFINITY),
    holdsPlace: plan.holdsPlace,
    isFloating: plan.licensingModel === "floating",
  };
}

export async function placesTaken(
  tx: Tx,
  license: LicenseRow,
  input: { instanceJkt: string; holdsPlace: boolean; now: Date },
): Promise<number> {
  const held = input.holdsPlace
    ? and(
        eq(activations.status, "deactivated"),
        isNull(activations.slotReleasedAt),
        gt(activations.documentExpiresAt, input.now),
      )
    : undefined;
  const [row] = await tx
    .select({ taken: countDistinct(activations.instanceJkt) })
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, license.vendorId),
        eq(activations.productId, license.productId),
        eq(activations.mode, license.mode),
        eq(activations.licenseId, license.id),
        ne(activations.instanceJkt, input.instanceJkt),
        or(eq(activations.status, "active"), held),
      ),
    );
  return row?.taken ?? 0;
}

export async function deactivateActivation(
  tx: Tx,
  row: ActivationRow,
  input: { actor: Actor; via: DeactivationVia; at: Date },
): Promise<ActivationRow | null> {
  const [updated] = await tx
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: input.at })
    .where(and(eq(activations.vendorId, row.vendorId), eq(activations.id, row.id), eq(activations.status, "active")))
    .returning();
  if (!updated) {
    return null;
  }
  await releaseActivationLeases(tx, input.actor, row, { at: input.at, baseOf: () => eventOf(tx, row, input.at) });
  await recordEvent(tx, input.actor, {
    action: "activation.deactivated",
    ...(await eventOf(tx, row, input.at)),
    data: { via: input.via, activationId: row.id, licenseId: row.licenseId },
  });
  return updated;
}

export async function assertServedHost(
  deps: Pick<BaseDeps, "db" | "now" | "config">,
  host: string,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "resellerId">,
) {
  const served = await hostServes(deps.db, host, deps.now());
  const hostVendorId = served?.vendorId ?? (await vendorOfWebHost(deps.db, host, deps.now()));
  const isOrphanHost =
    hostVendorId === null &&
    host !== new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname &&
    (await isUnderVendorHostDomain(deps.db, host));
  if (isOrphanHost || (hostVendorId !== null && hostVendorId !== license.vendorId)) {
    throw new AppError("not_found", defineMessage("this host does not serve this license"));
  }
  const isOther =
    served !== null &&
    (served.productId !== license.productId ||
      (served.mode !== null && served.mode !== license.mode) ||
      (served.resellerId !== null && served.resellerId !== license.resellerId));
  const isResellerLicenseElsewhere = license.resellerId !== null && served?.resellerId !== license.resellerId;
  if (isOther || isResellerLicenseElsewhere) {
    throw new AppError("wrong_host", defineMessage("this host does not serve this license"));
  }
}

export async function assertInstanceHost(
  deps: Pick<BaseDeps, "db" | "now" | "config">,
  host: string,
  row: ActivationRow,
) {
  const [license] = await deps.db
    .select({ resellerId: licenses.resellerId })
    .from(licenses)
    .where(and(eq(licenses.vendorId, row.vendorId), eq(licenses.id, row.licenseId)));
  if (!license) {
    throw termsMissing();
  }
  await assertServedHost(deps, host, { ...row, resellerId: license.resellerId });
}

function recentTakeovers(row: ActivationRow, now: Date): string[] {
  const since = secondsBefore(now, TAKEOVER_WINDOW_SECONDS).getTime();
  return row.takeovers.filter((at) => new Date(at).getTime() > since);
}

async function assertTakeoverAllowed(tx: Tx, row: ActivationRow, now: Date) {
  const recent = recentTakeovers(row, now);
  const max = await vendorSetting(tx, row.vendorId, "activations.takeoverMaxPer24h");
  if (recent.length < max) {
    return;
  }
  const oldest = Math.min(...recent.map((at) => new Date(at).getTime()));
  const retryAfter = Math.max(1, Math.ceil((oldest + TAKEOVER_WINDOW_SECONDS * 1000 - now.getTime()) / 1000));
  throw new AppError(
    "takeover_rate_limited",
    defineMessage("this activation reached {max} takeovers in 24 hours"),
    { max },
    { retryAfter },
  );
}

async function mailTakeover(deps: Deps, tx: Tx, license: LicenseRow, row: ActivationRow) {
  const context = await licenseMailContext(tx, deps, license);
  if (context) {
    await sendCustomerMail(tx, deps, context, {
      key: "takeover_notice",
      recipients: await managersOf(tx, license),
      values: () => ({ "instance.name": row.hostname ?? row.instanceJkt.slice(0, 8), "portal.url": context.portalUrl }),
    });
  }
}

export async function takeOverActivation(
  deps: Deps,
  tx: Tx,
  input: {
    previous: ActivationRow;
    license: LicenseRow;
    epoch: number;
    actor: Actor;
    by: "instance" | "dashboard" | "offline";
    values?: Partial<ActivationRow>;
  },
): Promise<ActivationRow> {
  const now = deps.now();
  const { previous, license } = input;
  await assertTakeoverAllowed(tx, previous, now);
  await deactivateActivation(tx, previous, { actor: input.actor, via: "takeover", at: now });
  const takeovers = [...recentTakeovers(previous, now), now.toISOString()];
  const [row] = await tx
    .insert(activations)
    .values({
      id: newId("act_", now),
      vendorId: previous.vendorId,
      productId: previous.productId,
      mode: previous.mode,
      licenseId: previous.licenseId,
      instanceJkt: previous.instanceJkt,
      instancePublicKey: previous.instancePublicKey,
      epoch: input.epoch,
      hostname: previous.hostname,
      labels: previous.labels,
      version: previous.version,
      status: "active",
      isOffline: previous.isOffline,
      firstSeenAt: now,
      lastSeenAt: now,
      lastIpTruncated: previous.lastIpTruncated,
      lastSignatureAt: previous.lastSignatureAt,
      takeovers,
      ...input.values,
    })
    .returning();
  if (!row) {
    throw activationNotFound();
  }
  await recordEvent(tx, input.actor, {
    action: "activation.takeover",
    ...(await eventOf(tx, row, now)),
    data: {
      activationId: row.id,
      previousActivationId: previous.id,
      licenseId: license.id,
      epoch: input.epoch,
      previousEpoch: previous.epoch,
      by: input.by,
    },
  });
  const customer = await customerName(tx, {
    vendorId: license.vendorId,
    mode: license.mode,
    customerId: license.customerId,
  });
  await emitNotice(tx, {
    type: "activation.takeover",
    vendorId: license.vendorId,
    resellerId: license.resellerId,
    mode: license.mode === "live" ? "live" : "test",
    subject: { type: "license", ref: license.id, name: customer ?? license.customerId },
    data: {
      licenseId: license.id,
      activationId: row.id,
      hostname: row.hostname,
      takeovers: takeovers.length,
      windowHours: TAKEOVER_WINDOW_SECONDS / SECONDS.hour,
    },
    dedupeKey: `activation.takeover:${row.id}`,
    at: now,
  });
  await mailTakeover(deps, tx, license, row);
  return row;
}

/**
 * The rate limit key of a signed instance call. Each copy of an activation keeps its own budget, so a
 * stale or restored copy does not spend the refresh of the current one; but the epoch is chosen by the
 * instance, so copies are grouped against the stored epoch (current, older, newer) instead of keyed by
 * the raw value. A raw epoch would give a new budget to every value.
 */
export async function instanceRateKey(deps: Pick<Deps, "db">, signed: SignedInstance, operation: string) {
  const [stored] = await deps.db
    .select({ epoch: activations.epoch })
    .from(activations)
    .where(and(eq(activations.vendorId, signed.vendorId), eq(activations.id, signed.activationId)));
  let copy = "current";
  if (stored === undefined || signed.epoch > stored.epoch) {
    copy = "newer";
  } else if (signed.epoch < stored.epoch) {
    copy = "older";
  }
  return `instance:${operation}:${signed.activationId}:${copy}`;
}

export async function recordEpochConflict(
  tx: Tx,
  row: ActivationRow,
  input: { actor: Actor; epoch: number; takeover: boolean; at: Date },
) {
  const since = new Date(input.at);
  since.setUTCHours(0, 0, 0, 0);
  const data = { activationId: row.id, takeover: input.takeover };
  if (await hasEvent(tx, { vendorId: row.vendorId, action: "activation.epoch_conflict", since, data })) {
    return;
  }
  await recordEvent(tx, input.actor, {
    action: "activation.epoch_conflict",
    ...(await eventOf(tx, row, input.at)),
    data: {
      activationId: row.id,
      licenseId: row.licenseId,
      epoch: input.epoch,
      storedEpoch: row.epoch,
      takeover: input.takeover,
    },
  });
}

export async function purgeActivationIps(deps: Pick<Deps, "db" | "now">) {
  const vendors = await deps.db
    .selectDistinct({ vendorId: activations.vendorId })
    .from(activations)
    .where(isNotNull(activations.lastIpTruncated));
  let purged = 0;
  for (const { vendorId } of vendors) {
    const days = await vendorSetting(deps.db, vendorId, "activations.ipRetentionDays");
    const cleared = await deps.db
      .update(activations)
      .set({ lastIpTruncated: null })
      .where(
        and(
          eq(activations.vendorId, vendorId),
          isNotNull(activations.lastIpTruncated),
          lt(activations.lastSeenAt, secondsBefore(deps.now(), days * SECONDS.day)),
        ),
      )
      .returning({ id: activations.id });
    purged += cleared.length;
  }
  return purged;
}

export async function purgeInstanceChallenges(deps: Pick<Deps, "db" | "now">) {
  const removed = await deps.db
    .delete(instanceChallenges)
    .where(lt(instanceChallenges.expiresAt, deps.now()))
    .returning({ value: instanceChallenges.value });
  return removed.length;
}

export function activationView(row: ActivationRow) {
  return {
    id: row.id,
    licenseId: row.licenseId,
    productId: row.productId,
    instanceJkt: row.instanceJkt,
    epoch: row.epoch,
    status: row.status,
    hostname: row.hostname,
    labels: row.labels,
    version: row.version,
    isOffline: row.isOffline,
    documentExpiresAt: row.documentExpiresAt?.toISOString() ?? null,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    lastIp: row.lastIpTruncated,
    deactivatedAt: row.deactivatedAt?.toISOString() ?? null,
    slotReleasedAt: row.slotReleasedAt?.toISOString() ?? null,
  };
}

const NOT_FOUND = defineMessage("activation not found");

export async function ownedActivation(tx: Tx, principal: Principal, id: string): Promise<ActivationRow> {
  const [found] = await tx
    .select({ row: activations })
    .from(activations)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, activations.vendorId),
        eq(licenses.productId, activations.productId),
        eq(licenses.mode, activations.mode),
        eq(licenses.id, activations.licenseId),
      ),
    )
    .where(
      and(
        eq(activations.vendorId, principal.vendorId),
        eq(activations.mode, principal.mode),
        eq(activations.id, id),
        resellerMatches(licenses.resellerId, principal),
      ),
    );
  const productIds = principal.productIds;
  if (!found || (productIds && !productIds.includes(found.row.productId))) {
    throw new AppError("not_found", NOT_FOUND);
  }
  assertProductWritable(principal, found.row.productId);
  return found.row;
}

export async function claimRequest(
  tx: Tx,
  request: { jkt: string; fingerprint: string; claims: { iat: number } },
  lifetimeSeconds: number,
): Promise<boolean> {
  const [claimed] = await tx
    .insert(instanceChallenges)
    .values({
      instanceJkt: request.jkt,
      kind: "request",
      value: request.fingerprint,
      expiresAt: fromNumericDate(request.claims.iat + lifetimeSeconds),
    })
    .onConflictDoNothing()
    .returning({ value: instanceChallenges.value });
  return claimed !== undefined;
}

export type Upserted =
  | { kind: "conflict" }
  | { kind: "active"; activation: ActivationRow; previous: ActivationRow | null };

export async function upsertActivation(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  input: {
    jkt: string;
    claims: { jwk: CompositeJwk; epoch: number; takeover: boolean; iat: number };
    actor: Actor;
    by: "instance" | "offline";
    valuesFor: (previous: ActivationRow | null) => Promise<Partial<ActivationRow>>;
  },
): Promise<Upserted> {
  const now = deps.now();
  const { claims, actor } = input;
  const requestedAt = acceptedAt(fromNumericDate(claims.iat), now);
  const existing = await liveActivationOf(tx, license, input.jkt);
  if (existing) {
    const verdict = epochVerdict(existing, claims);
    if (verdict === "conflict") {
      await recordEpochConflict(tx, existing, { actor, epoch: claims.epoch, takeover: claims.takeover, at: now });
      return { kind: "conflict" };
    }
    const values = {
      ...(await input.valuesFor(existing)),
      lastRequestAt: laterOf(existing.lastRequestAt, requestedAt),
    };
    if (verdict === "takeover") {
      const taken = await takeOverActivation(deps, tx, {
        previous: existing,
        license,
        epoch: claims.epoch,
        actor,
        by: input.by,
        values,
      });
      return { kind: "active", activation: taken, previous: existing };
    }
    const [updated] = await tx
      .update(activations)
      .set(values)
      .where(and(eq(activations.vendorId, existing.vendorId), eq(activations.id, existing.id)))
      .returning();
    return { kind: "active", activation: updated ?? existing, previous: existing };
  }
  const rules = await placeRules(tx, license);
  const certified = await signerMaxActivations(tx, scopeOf(license), license.resellerId, now);
  const max = rules.isFloating ? certified : Math.min(rules.maxActivations, certified);
  const holdsPlace = rules.holdsPlace && !rules.isFloating;
  const taken = await placesTaken(tx, license, { instanceJkt: input.jkt, holdsPlace, now });
  if (taken >= max) {
    throw new AppError(
      "instance_limit_reached",
      defineMessage("the license allows {max} activations and all of them are in use"),
      { max },
    );
  }
  const [created] = await tx
    .insert(activations)
    .values({
      id: newId("act_", now),
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      licenseId: license.id,
      instanceJkt: input.jkt,
      instancePublicKey: claims.jwk.pub,
      epoch: claims.epoch,
      status: "active",
      firstSeenAt: now,
      lastSeenAt: now,
      ...(await input.valuesFor(null)),
      lastRequestAt: requestedAt,
    })
    .returning();
  if (!created) {
    throw activationNotFound();
  }
  await recordEvent(tx, actor, {
    action: "activation.created",
    ...licenseEventBase(license, now),
    data: { activationId: created.id, licenseId: license.id, epoch: claims.epoch, hostname: created.hostname },
  });
  await measureFirstVerify(tx, { ...license, at: now });
  return { kind: "active", activation: created, previous: null };
}
