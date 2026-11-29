import { createHash } from "node:crypto";
import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { storeSettings } from "@marquekey/db/store-settings";
import { type TrialSource, trialAbuseSignals, trialClaims, trials } from "@marquekey/db/trials";
import type { CompositeJwk } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays, addSeconds } from "@marquekey/platform/time";
import { and, asc, eq, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import { upsertActivation } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { buyerContactsOf, licenseMailContext, sendCustomerMail } from "../emails/emails.customer.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { emailLicenseKey } from "../licenses/licenses.keys.ts";
import { issueTrialLicense, setTrialEnd } from "../licenses/licenses.trial.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { noticeTrialConverted } from "./trials.vendor-notices.ts";

export type TrialRow = typeof trials.$inferSelect;

export interface TrialScope {
  vendorId: string;
  productId: string;
  mode: string;
  resellerId: string | null;
}

export interface TrialInstance {
  jkt: string;
  request: { jwk: CompositeJwk; epoch: number; iat: number; nonce: string } | null;
}

export interface TrialRequestUse {
  idHash: string;
  take: (tx: Tx) => Promise<{ instance: TrialInstance; returnUrl: string } | null>;
}

export interface TrialStart {
  scope: TrialScope;
  customerOf: (tx: Tx) => Promise<string>;
  storeCustomerId: string | null;
  source: TrialSource;
  instance: TrialInstance | null;
  request?: TrialRequestUse | null;
  ip: string | null;
  recipientEmail: string | null;
  actor: Actor;
}

const TRIAL_USED = defineMessage("this customer, instance or key already had a trial of this product");

export function trialRequestNotFound() {
  return new AppError("trial_request_not_found", defineMessage("the trial request does not exist or has expired"));
}

function trialUsed() {
  return new AppError("trial_used", TRIAL_USED);
}

export function nonceHashOf(nonce: string): string {
  return createHash("sha256").update(nonce).digest("hex");
}

export function trialView(row: TrialRow) {
  return {
    id: row.id,
    productId: row.productId,
    licenseId: row.licenseId,
    customerId: row.customerId,
    source: row.source,
    instance: row.instanceJkt,
    endsAt: row.endsAt.toISOString(),
    selfExtendedAt: row.selfExtendedAt?.toISOString() ?? null,
    salesExtendedSeconds: row.salesExtendedSeconds,
    convertedAt: row.convertedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function trialDaysOf(db: Deps["db"] | Tx, scope: Omit<TrialScope, "resellerId">): Promise<number> {
  const [row] = await db
    .select({ trial: storeSettings.trial })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  const days = row?.trial.days;
  return typeof days === "number" ? days : vendorSetting(db, scope.vendorId, "trials.defaultDays");
}

async function trialPlanOf(tx: Tx, scope: TrialScope): Promise<string> {
  const [plan] = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        eq(plans.termDefault, "trial"),
        eq(plans.kind, "license"),
        eq(plans.licensingModel, "node_locked"),
        resellerMatches(plans.resellerId, scope),
        isNull(plans.archivedAt),
      ),
    )
    .orderBy(asc(plans.createdAt), asc(plans.id))
    .limit(1);
  if (!plan) {
    throw new AppError("unknown_plan", defineMessage("the product has no trial plan"));
  }
  return plan.id;
}

function whereScope(scope: Omit<TrialScope, "resellerId">) {
  return and(eq(trials.vendorId, scope.vendorId), eq(trials.productId, scope.productId), eq(trials.mode, scope.mode));
}

async function isClaimed(tx: Tx, trial: TrialRow): Promise<boolean> {
  const [claimed] = await tx
    .select({ nonceHash: trialClaims.nonceHash })
    .from(trialClaims)
    .where(
      and(
        eq(trialClaims.vendorId, trial.vendorId),
        eq(trialClaims.trialId, trial.id),
        isNotNull(trialClaims.claimedAt),
      ),
    )
    .limit(1);
  return claimed !== undefined;
}

async function registerNonce(tx: Tx, trial: TrialRow, nonce: string, at: Date) {
  await tx
    .insert(trialClaims)
    .values({
      nonceHash: nonceHashOf(nonce),
      vendorId: trial.vendorId,
      productId: trial.productId,
      mode: trial.mode,
      trialId: trial.id,
      createdAt: at,
    })
    .onConflictDoNothing();
}

async function previousTrials(tx: Tx, start: TrialStart, customerId: string): Promise<TrialRow[]> {
  const { instance } = start;
  return tx
    .select()
    .from(trials)
    .where(
      and(
        whereScope(start.scope),
        or(
          eq(trials.customerId, customerId),
          start.storeCustomerId === null ? undefined : eq(trials.storeCustomerId, start.storeCustomerId),
          instance === null ? undefined : eq(trials.instanceJkt, instance.jkt),
          instance?.request ? eq(trials.instancePublicKey, instance.request.jwk.pub) : undefined,
        ),
      ),
    );
}

async function hasLicense(tx: Tx, scope: TrialScope, customerId: string): Promise<boolean> {
  const [owned] = await tx
    .select({ id: licenses.id })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        eq(licenses.customerId, customerId),
      ),
    )
    .limit(1);
  return owned !== undefined;
}

async function countAddress(tx: Tx, scope: TrialScope, ip: string, at: Date) {
  const day = at.toISOString().slice(0, 10);
  const valueHash = createHash("sha256").update(rateLimitAddress(ip)).digest("hex");
  const [counted] = await tx
    .insert(trialAbuseSignals)
    .values({
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      kind: "ip",
      valueHash,
      day,
      count: 1,
    })
    .onConflictDoUpdate({
      target: [
        trialAbuseSignals.vendorId,
        trialAbuseSignals.productId,
        trialAbuseSignals.mode,
        trialAbuseSignals.kind,
        trialAbuseSignals.valueHash,
        trialAbuseSignals.day,
      ],
      set: { count: sql`${trialAbuseSignals.count} + 1` },
    })
    .returning({ count: trialAbuseSignals.count });
  const max = await instanceSetting(tx, "trials.maxPerIpPerDay");
  if ((counted?.count ?? 0) > max) {
    throw new AppError("trial_rate_limited", defineMessage("too many trials from this address today"));
  }
}

async function sameUnclaimed(
  tx: Tx,
  start: TrialStart & { customerId: string },
  previous: readonly TrialRow[],
  at: Date,
): Promise<TrialRow | null> {
  const [only, ...others] = previous;
  const { instance } = start;
  const request = instance?.request;
  const isSame =
    only !== undefined &&
    others.length === 0 &&
    request !== undefined &&
    request !== null &&
    only.source === start.source &&
    only.customerId === start.customerId &&
    only.instanceJkt === instance?.jkt;
  if (!isSame || (await isClaimed(tx, only))) {
    return null;
  }
  await registerNonce(tx, only, request.nonce, at);
  if (start.request && start.request.idHash !== only.requestIdHash) {
    const [renewed] = await tx
      .update(trials)
      .set({ requestIdHash: start.request.idHash })
      .where(and(eq(trials.vendorId, only.vendorId), eq(trials.id, only.id)))
      .returning();
    return renewed ?? only;
  }
  return only;
}

async function sendTrialKey(
  tx: Tx,
  deps: Deps,
  license: LicenseRow,
  recipientEmail: string | null,
  key: string,
  endsAt: Date,
) {
  const recipients = await buyerContactsOf(tx, license, recipientEmail);
  if (recipients.length === 0) {
    return;
  }
  await emailLicenseKey(tx, deps, license, recipients, key);
  const context = await licenseMailContext(tx, deps, license);
  if (context) {
    await sendCustomerMail(tx, deps, context, {
      key: "trial_started",
      recipients,
      values: () => ({ "trial.endsAt": endsAt.toISOString().slice(0, 10), "portal.url": context.portalUrl }),
    });
  }
}

async function insertTrial(deps: Deps, tx: Tx, start: TrialStart & { customerId: string }) {
  const now = deps.now();
  const { scope, instance } = start;
  const days = await trialDaysOf(tx, scope);
  const endsAt = addDays(now, days);
  const planId = await trialPlanOf(tx, scope);
  const issued = await issueTrialLicense(
    tx,
    scope,
    { customerId: start.customerId, planId, contractEndsAt: endsAt },
    start.actor,
    now,
  );
  const { license } = issued;
  const request = instance?.request ?? null;
  if (instance && request) {
    await upsertActivation(deps, tx, license, {
      jkt: instance.jkt,
      claims: { jwk: request.jwk, epoch: request.epoch, takeover: false, iat: request.iat },
      actor: start.actor,
      by: "instance",
      valuesFor: async () => ({ isOffline: false }),
    });
  }
  const [trial] = await tx
    .insert(trials)
    .values({
      id: newId("trl_", now),
      vendorId: scope.vendorId,
      productId: scope.productId,
      mode: scope.mode,
      licenseId: license.id,
      customerId: start.customerId,
      storeCustomerId: start.storeCustomerId,
      source: start.source,
      instanceJkt: instance?.jkt ?? null,
      instancePublicKey: request?.jwk.pub ?? null,
      nonceHash: request ? nonceHashOf(request.nonce) : null,
      requestIdHash: start.request?.idHash ?? null,
      endsAt,
      createdAt: now,
    })
    .returning();
  const created = trial as TrialRow;
  if (request) {
    await registerNonce(tx, created, request.nonce, now);
  }
  await recordEvent(tx, start.actor, {
    action: "trial.started",
    ...licenseEventBase(license, now),
    data: { trialId: created.id, source: start.source, instance: instance?.jkt ?? null, endsAt: endsAt.toISOString() },
  });
  await sendTrialKey(tx, deps, license, start.recipientEmail, issued.licenseKey, endsAt);
  return { trial: created, licenseKey: issued.licenseKey };
}

async function trialOfRequest(tx: Tx, start: TrialStart, idHash: string): Promise<TrialRow | null> {
  const [found] = await tx
    .select()
    .from(trials)
    .where(
      and(
        whereScope(start.scope),
        eq(trials.requestIdHash, idHash),
        start.storeCustomerId === null ? sql`false` : eq(trials.storeCustomerId, start.storeCustomerId),
      ),
    );
  return found ?? null;
}

export async function startTrial(deps: Deps, start: TrialStart) {
  const { scope } = start;
  return deps.db
    .transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`trials:${scope.vendorId}:${scope.productId}:${scope.mode}`}, 0))`,
      );
      const taken = start.request ? await start.request.take(tx) : null;
      if (start.request && taken === null) {
        const earlier = await trialOfRequest(tx, start, start.request.idHash);
        if (earlier === null) {
          throw trialRequestNotFound();
        }
        return { trial: earlier, licenseKey: null, isCreated: false, returnUrl: null };
      }
      const begun = taken === null ? start : { ...start, instance: taken.instance };
      const returnUrl = taken?.returnUrl ?? null;
      const customerId = await begun.customerOf(tx);
      const previous = await previousTrials(tx, begun, customerId);
      const same = await sameUnclaimed(tx, { ...begun, customerId }, previous, deps.now());
      if (same) {
        return { trial: same, licenseKey: null, isCreated: false, returnUrl };
      }
      const hasBought = begun.source !== "sales" && (await hasLicense(tx, scope, customerId));
      if (previous.length > 0 || hasBought) {
        throw trialUsed();
      }
      if (begun.ip !== null) {
        await countAddress(tx, scope, begun.ip, deps.now());
      }
      const created = await insertTrial(deps, tx, { ...begun, customerId });
      return { ...created, isCreated: true, returnUrl };
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? trialUsed() : error;
    });
}

export async function extendTrialIn(
  deps: Deps,
  tx: Tx,
  found: { trial: TrialRow; license: LicenseRow },
  input: { seconds: number; by: "customer" | "sales"; actor: Actor },
) {
  const now = deps.now();
  const { trial, license } = found;
  const from = trial.endsAt > now ? trial.endsAt : now;
  const endsAt = addSeconds(from, input.seconds);
  await setTrialEnd(tx, license, endsAt, now);
  const [row] = await tx
    .update(trials)
    .set({
      endsAt,
      endingNoticedAt: null,
      endedAt: null,
      ...(input.by === "customer"
        ? { selfExtendedAt: now }
        : { salesExtendedSeconds: trial.salesExtendedSeconds + input.seconds }),
    })
    .where(and(eq(trials.vendorId, trial.vendorId), eq(trials.id, trial.id)))
    .returning();
  await recordEvent(tx, input.actor, {
    action: "trial.extended",
    ...licenseEventBase(license, now),
    data: {
      trialId: trial.id,
      by: input.by,
      seconds: input.seconds,
      previousEndsAt: trial.endsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    },
  });
  return row as TrialRow;
}

export async function markTrialConverted(
  tx: Tx,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id" | "customerId" | "resellerId">,
  to: "store" | "sales",
  actor: Actor,
  at: Date,
): Promise<TrialRow | null> {
  const [row] = await tx
    .update(trials)
    .set({ convertedAt: at })
    .where(and(whereScope(license), eq(trials.licenseId, license.id), isNull(trials.convertedAt)))
    .returning();
  if (!row) {
    return null;
  }
  await recordEvent(tx, actor, {
    action: "trial.converted",
    ...licenseEventBase(license, at),
    data: { trialId: row.id, to },
  });
  await noticeTrialConverted(tx, license, row, to, at);
  return row;
}

export async function lockTrialOf(tx: Tx, where: SQL | undefined) {
  const [found] = await tx
    .select({ trial: trials, license: licenses })
    .from(trials)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, trials.vendorId),
        eq(licenses.productId, trials.productId),
        eq(licenses.mode, trials.mode),
        eq(licenses.id, trials.licenseId),
      ),
    )
    .where(where)
    .for("update");
  if (!found) {
    throw new AppError("not_found", defineMessage("trial not found"));
  }
  return found;
}

export function assertExtendable(found: { trial: TrialRow; license: LicenseRow }) {
  if (found.trial.convertedAt !== null || found.license.status === "revoked") {
    throw new AppError("invalid_transition", defineMessage("only a trial that was not converted can be extended"));
  }
}

export function extensionLimit(remaining: number) {
  return new AppError(
    "trial_extension_limit",
    defineMessage("the trial can be extended by {remaining} more seconds at most"),
    { remaining },
    { remaining },
  );
}
