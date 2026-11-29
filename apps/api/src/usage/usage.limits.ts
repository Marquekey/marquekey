import type { Db, Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { type UsageSource, usageReports } from "@marquekey/db/usage";
import { and, desc, eq, inArray } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { customerName } from "../customers/customers.service.ts";
import { licenseMailContext, managersOf, sendCustomerMail } from "../emails/emails.customer.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import type { KnownTerms, LicenseRow } from "../licenses/licenses.documents.ts";
import { documentLimits, setOverLimit } from "../licenses/licenses.limits.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";

const SYSTEM = { type: "system" } as const;

export interface LatestUsage {
  activationId: string;
  reportedAt: Date;
  source: UsageSource;
  usage: Record<string, number>;
}

export async function latestUsages(
  tx: Db | Tx,
  ref: { vendorId: string },
  activationIds: readonly string[],
): Promise<LatestUsage[]> {
  if (activationIds.length === 0) {
    return [];
  }
  return tx
    .selectDistinctOn([usageReports.activationId], {
      activationId: usageReports.activationId,
      reportedAt: usageReports.reportedAt,
      source: usageReports.source,
      usage: usageReports.usage,
    })
    .from(usageReports)
    .where(and(eq(usageReports.vendorId, ref.vendorId), inArray(usageReports.activationId, [...activationIds])))
    .orderBy(usageReports.activationId, desc(usageReports.reportedAt), desc(usageReports.id));
}

export function sumCounters(reports: readonly Pick<LatestUsage, "usage">[]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const { usage } of reports) {
    for (const [key, value] of Object.entries(usage)) {
      totals[key] = (totals[key] ?? 0) + value;
    }
  }
  return Object.fromEntries(Object.entries(totals).sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function activeActivationIds(tx: Db | Tx, license: Pick<LicenseRow, "vendorId" | "id">) {
  const rows = await tx
    .select({ id: activations.id })
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, license.vendorId),
        eq(activations.licenseId, license.id),
        eq(activations.status, "active"),
      ),
    );
  return rows.map((row) => row.id);
}

export async function currentUsage(tx: Db | Tx, license: Pick<LicenseRow, "vendorId" | "id">) {
  return sumCounters(await latestUsages(tx, license, await activeActivationIds(tx, license)));
}

export function overLimitOf(limits: Record<string, number>, current: Record<string, number>) {
  return Object.entries(limits)
    .flatMap(([limit, max]) => {
      const used = current[limit] ?? 0;
      return used > max ? [{ limit, used, max }] : [];
    })
    .sort((a, b) => (a.limit < b.limit ? -1 : 1));
}

function isEnforced(license: LicenseRow, at: Date): boolean {
  if (license.status !== "active") {
    return false;
  }
  return !(license.term === "fixed" && license.contractEndsAt !== null && license.contractEndsAt <= at);
}

async function mailLimitReached(deps: Deps, tx: Tx, license: LicenseRow, limit: string) {
  if (!(await vendorSetting(tx, license.vendorId, "emails.limitReachedToCustomers"))) {
    return;
  }
  const context = await licenseMailContext(tx, deps, license);
  if (context) {
    await sendCustomerMail(tx, deps, context, {
      key: "limit_reached",
      recipients: await managersOf(tx, license),
      values: () => ({ "limit.name": limit, "portal.url": context.portalUrl }),
    });
  }
}

export type LimitsRef = Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">;

export interface PendingLimits {
  ref: LimitsRef;
  at: Date;
  known?: KnownTerms | undefined;
}

type LicenseLock = "wait" | "skip";

async function lockedLicense(tx: Tx, ref: LimitsRef, lock: LicenseLock): Promise<LicenseRow | null> {
  const query = tx
    .select()
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, ref.vendorId),
        eq(licenses.productId, ref.productId),
        eq(licenses.mode, ref.mode),
        eq(licenses.id, ref.id),
      ),
    );
  const [row] = await (lock === "skip" ? query.for("no key update", { skipLocked: true }) : query.for("no key update"));
  return row ?? null;
}

async function evaluateLimits(deps: Deps, tx: Tx, pending: PendingLimits, lock: LicenseLock): Promise<boolean> {
  const { ref, at } = pending;
  const license = await lockedLicense(tx, ref, lock);
  if (!license) {
    return false;
  }
  const over = isEnforced(license, at)
    ? overLimitOf(await documentLimits(deps, tx, license, pending.known), await currentUsage(tx, license))
    : [];
  await setOverLimit(tx, license, over, at);
  if (over.length === 0) {
    return true;
  }
  const day = at.toISOString().slice(0, 10);
  const name = await customerName(tx, {
    vendorId: license.vendorId,
    mode: license.mode,
    customerId: license.customerId,
  });
  for (const { limit, used, max } of over) {
    const noticeId = await emitNotice(tx, {
      type: "usage.limit_reached",
      vendorId: license.vendorId,
      resellerId: license.resellerId,
      mode: modeOf(license.mode),
      subject: { type: "license", ref: license.id, name: name ?? license.id },
      dedupeKey: `usage.limit_reached:${license.id}:${limit}:${day}`,
      data: { licenseId: license.id, limitKey: limit, limitName: limit, limit: max, observed: used },
      at,
    });
    if (noticeId !== null) {
      await mailLimitReached(deps, tx, license, limit);
      await recordEvent(tx, SYSTEM, {
        action: "usage.limit_reached",
        ...licenseEventBase(license, at),
        data: { licenseId: license.id, limit, used, max },
      });
    }
  }
  return true;
}

interface Run {
  again: boolean;
  at: Date;
  drained: Promise<void>;
}

const runs = new Map<string, Run>();

function laterOf(a: Date, b: Date): Date {
  return a > b ? a : b;
}

function attempt(deps: Deps, pending: PendingLimits, lock: LicenseLock): Promise<boolean> {
  return deps.db.transaction((tx) => evaluateLimits(deps, tx, pending, lock));
}

async function drain(deps: Deps, ref: LimitsRef, run: Run) {
  try {
    do {
      run.again = false;
      await attempt(deps, { ref, at: run.at }, "wait");
    } while (run.again);
  } catch (error) {
    deps.log("usage.limits_failed", { licenseId: ref.id, ...failureOf(error) });
  } finally {
    runs.delete(ref.id);
  }
}

export async function evaluateReportedLimits(deps: Deps, pending: PendingLimits | null | undefined) {
  if (!pending) {
    return;
  }
  const { ref } = pending;
  const running = runs.get(ref.id);
  if (running) {
    running.again = true;
    running.at = laterOf(running.at, pending.at);
    return;
  }
  const run: Run = { again: false, at: pending.at, drained: Promise.resolve() };
  runs.set(ref.id, run);
  const isEvaluated = await attempt(deps, pending, "skip").catch((error: unknown) => {
    deps.log("usage.limits_failed", { licenseId: ref.id, ...failureOf(error) });
    return true;
  });
  if (isEvaluated && !run.again) {
    runs.delete(ref.id);
    return;
  }
  run.again = true;
  run.drained = drain(deps, ref, run);
}

export async function settledLimits() {
  while (runs.size > 0) {
    await Promise.all([...runs.values()].map((run) => run.drained));
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
