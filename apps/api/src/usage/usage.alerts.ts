import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { usageAlertRules } from "@marquekey/db/meters";
import { usagePeriods } from "@marquekey/db/usage";
import { startOfUtcMonth } from "@marquekey/platform/time";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { hasEvent, recordEvent } from "../audit/audit.service.ts";
import { customerName } from "../customers/customers.service.ts";
import { licenseMailContext, managersOf, sendCustomerMail } from "../emails/emails.customer.ts";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { documentLimits } from "../licenses/licenses.limits.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { currentUsage } from "./usage.limits.ts";
import type { MeterRow, PeriodRow } from "./usage.rollup.ts";

export type AlertRuleRow = typeof usageAlertRules.$inferSelect;

const SYSTEM = { type: "system" } as const;

export const percentOf = (used: number, allowed: number) => Math.floor((used * 100) / allowed);

export const isReached = (used: number, allowed: number, thresholdPercent: number) =>
  allowed > 0 && used * 100 >= thresholdPercent * allowed;

interface Fired {
  rule: AlertRuleRow;
  license: LicenseRow;
  used: number;
  allowed: number;
  at: Date;
  periodId: string | null;
}

async function fire(deps: Deps, tx: Tx, fired: Fired) {
  const { rule, license, used, allowed, at, periodId } = fired;
  const percent = percentOf(used, allowed);
  await recordEvent(tx, SYSTEM, {
    action: "usage.threshold_reached",
    ...licenseEventBase(license, at),
    data: {
      licenseId: license.id,
      ruleId: rule.id,
      periodId,
      target: rule.target,
      key: rule.key,
      thresholdPercent: rule.thresholdPercent,
      percent,
      used,
      allowed,
    },
  });
  if (rule.notify !== "customer") {
    const name = await customerName(tx, {
      vendorId: license.vendorId,
      mode: license.mode,
      customerId: license.customerId,
    });
    await emitNotice(tx, {
      type: "usage.threshold_reached",
      vendorId: license.vendorId,
      resellerId: license.resellerId,
      mode: modeOf(license.mode),
      subject: { type: "license", ref: license.id, name: name ?? license.id },
      dedupeKey: `usage.threshold_reached:${license.id}:${rule.id}:${periodId ?? at.toISOString().slice(0, 7)}`,
      data: {
        licenseId: license.id,
        ruleId: rule.id,
        target: rule.target,
        key: rule.key,
        thresholdPercent: rule.thresholdPercent,
        percent,
        used,
        allowed,
      },
      at,
    });
  }
  if (rule.notify !== "vendor") {
    const context = await licenseMailContext(tx, deps, license);
    if (context) {
      await sendCustomerMail(tx, deps, context, {
        key: "limit_reached",
        recipients: await managersOf(tx, license),
        values: () => ({ "limit.name": `${rule.key} (${percent}%)`, "portal.url": context.portalUrl }),
      });
    }
  }
}

export function meterAlertRules(tx: Tx, scope: { vendorId: string; productId?: string; mode?: string; key?: string }) {
  return tx
    .select()
    .from(usageAlertRules)
    .where(
      and(
        eq(usageAlertRules.vendorId, scope.vendorId),
        scope.productId === undefined ? undefined : eq(usageAlertRules.productId, scope.productId),
        scope.mode === undefined ? undefined : eq(usageAlertRules.mode, scope.mode),
        eq(usageAlertRules.target, "meter"),
        scope.key === undefined ? undefined : eq(usageAlertRules.key, scope.key),
        eq(usageAlertRules.enabled, true),
      ),
    )
    .orderBy(asc(usageAlertRules.thresholdPercent), asc(usageAlertRules.id));
}

export async function evaluateMeterAlerts(
  deps: Deps,
  tx: Tx,
  input: { period: PeriodRow; meter: MeterRow; license: LicenseRow; now: Date },
  vendorRules?: readonly AlertRuleRow[],
): Promise<PeriodRow> {
  const { period, meter, license, now } = input;
  if (period.status !== "open" || period.estimated || now >= period.endsAt) {
    return period;
  }
  const allowed = period.included + period.prepaidQuantity;
  const used = period.overrideValue ?? period.observedMax;
  const rules =
    vendorRules === undefined
      ? await meterAlertRules(tx, { ...period, key: meter.key })
      : vendorRules.filter(
          (rule) => rule.productId === period.productId && rule.mode === period.mode && rule.key === meter.key,
        );
  const due = rules.filter(
    (rule) => !period.alertsSent.includes(rule.id) && isReached(used, allowed, rule.thresholdPercent),
  );
  if (due.length === 0) {
    return period;
  }
  const [updated] = await tx
    .update(usagePeriods)
    .set({ alertsSent: [...period.alertsSent, ...due.map((rule) => rule.id)] })
    .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)))
    .returning();
  for (const rule of due) {
    await fire(deps, tx, { rule, license, used, allowed, at: now, periodId: period.id });
  }
  return updated ?? period;
}

async function evaluateLicenseLimits(deps: Deps, license: LicenseRow, rules: readonly AlertRuleRow[], now: Date) {
  await deps.db.transaction(async (tx) => {
    const limits = await documentLimits(deps, tx, license);
    const current = await currentUsage(tx, license);
    for (const rule of rules) {
      const allowed = limits[rule.key];
      const used = current[rule.key] ?? 0;
      if (allowed === undefined || !isReached(used, allowed, rule.thresholdPercent)) {
        continue;
      }
      const sent = await hasEvent(tx, {
        vendorId: license.vendorId,
        action: "usage.threshold_reached",
        since: startOfUtcMonth(now),
        data: { ruleId: rule.id, licenseId: license.id },
      });
      if (!sent) {
        await fire(deps, tx, { rule, license, used, allowed, at: now, periodId: null });
      }
    }
  });
}

export async function evaluateLimitAlerts(
  deps: Deps,
  vendorId: string,
  licenseIds: readonly string[] | null,
  now: Date,
): Promise<boolean> {
  if (licenseIds !== null && licenseIds.length === 0) {
    return true;
  }
  const rules = await deps.db
    .select()
    .from(usageAlertRules)
    .where(
      and(
        eq(usageAlertRules.vendorId, vendorId),
        eq(usageAlertRules.target, "limit"),
        eq(usageAlertRules.enabled, true),
      ),
    );
  const batchSize = await instanceSetting(deps.db, "usage.alertsBatchSize");
  let ok = true;
  for (const scope of new Set(rules.map((rule) => `${rule.productId}\u0000${rule.mode}`))) {
    const [productId = "", mode = ""] = scope.split("\u0000");
    const scoped = rules.filter((rule) => rule.productId === productId && rule.mode === mode);
    let after = "";
    for (;;) {
      const batch = await deps.db
        .select()
        .from(licenses)
        .where(
          and(
            eq(licenses.vendorId, vendorId),
            eq(licenses.productId, productId),
            eq(licenses.mode, mode),
            eq(licenses.status, "active"),
            gt(licenses.id, after),
            licenseIds === null ? undefined : inArray(licenses.id, [...licenseIds]),
          ),
        )
        .orderBy(asc(licenses.id))
        .limit(batchSize);
      for (const license of batch) {
        try {
          await evaluateLicenseLimits(deps, license, scoped, now);
        } catch (error) {
          ok = false;
          deps.log("usage.alerts_failed", { licenseId: license.id, ...failureOf(error) });
        }
      }
      const last = batch.at(-1);
      if (!last || batch.length < batchSize) {
        break;
      }
      after = last.id;
    }
  }
  return ok;
}
