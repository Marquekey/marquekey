import type { Tx } from "@marquekey/db";
import { customers } from "@marquekey/db/customers";
import { events } from "@marquekey/db/events";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { NOTICE_DAYS_MAX } from "@marquekey/platform/licenses/licenses.settings";
import { addDays, addSeconds, daysBefore, daysUntil } from "@marquekey/platform/time";
import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { licenseMailContext, managersOf, sendCustomerMail } from "../emails/emails.customer.ts";
import type { Deps } from "../infra/context.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import { hasLiveSubscription } from "../license-commercial/license-commercial.service.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { type LicenseRow, termsMissing } from "./licenses.documents.ts";
import { overridesFor } from "./licenses.terms.ts";
import { licenseEventBase } from "./licenses.view.ts";

const SYSTEM = { type: "system" } as const;

async function graceSecondsOf(tx: Tx, license: LicenseRow): Promise<number> {
  const [plan] = await tx
    .select({ graceSeconds: plans.graceSeconds })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, license.vendorId),
        eq(plans.productId, license.productId),
        eq(plans.mode, license.mode),
        eq(plans.id, license.planId),
      ),
    );
  if (!plan) {
    throw termsMissing();
  }
  return (await overridesFor(tx, license)).graceSeconds ?? plan.graceSeconds;
}

async function mailGrace(deps: Deps, tx: Tx, license: LicenseRow, now: Date) {
  const endsAt = license.contractEndsAt;
  const grace = await graceSecondsOf(tx, license);
  if (endsAt === null || grace <= 0 || addSeconds(endsAt, grace) <= now) {
    return;
  }
  const context = await licenseMailContext(tx, deps, license);
  if (context) {
    await sendCustomerMail(tx, deps, context, {
      key: "payment_grace",
      recipients: await managersOf(tx, license),
      values: () => ({
        "grace.endsAt": addSeconds(endsAt, grace).toISOString().slice(0, 10),
        "portal.url": context.portalUrl,
      }),
    });
  }
}

async function mailRenewal(deps: Deps, tx: Tx, license: LicenseRow, endsAt: Date) {
  if (await hasLiveSubscription(tx, license)) {
    return;
  }
  const context = await licenseMailContext(tx, deps, license);
  if (context) {
    await sendCustomerMail(tx, deps, context, {
      key: "renewal_upcoming",
      recipients: await managersOf(tx, license),
      values: () => ({ "license.endsAt": endsAt.toISOString().slice(0, 10), "portal.url": context.portalUrl }),
    });
  }
}

export async function expireLicenses(deps: Deps): Promise<number> {
  const now = deps.now();
  const settings = await readSettings(deps.db, ["licenses.jobBatchSize", "licenses.expiredLookbackDays"]);
  const unmarked = sql`not exists (select 1 from ${events} e
    where e.vendor_id = ${licenses.vendorId} and e.license_id = ${licenses.id} and e.action = 'license.expired'
    and (e.data->>'contractEndsAt')::timestamptz = ${licenses.contractEndsAt})`;
  let total = 0;
  for (;;) {
    const due = await deps.db
      .select()
      .from(licenses)
      .where(
        and(
          eq(licenses.term, "fixed"),
          inArray(licenses.status, ["active", "suspended"]),
          isNotNull(licenses.contractEndsAt),
          lte(licenses.contractEndsAt, now),
          gt(licenses.contractEndsAt, daysBefore(now, settings["licenses.expiredLookbackDays"])),
          unmarked,
        ),
      )
      .orderBy(asc(licenses.contractEndsAt), asc(licenses.id))
      .limit(settings["licenses.jobBatchSize"]);
    for (const license of due) {
      await deps.db.transaction(async (tx) => {
        await recordEvent(tx, SYSTEM, {
          action: "license.expired",
          ...licenseEventBase(license, now),
          data: { licenseId: license.id, contractEndsAt: license.contractEndsAt?.toISOString() ?? null },
        });
        await mailGrace(deps, tx, license, now);
      });
    }
    total += due.length;
    if (due.length < settings["licenses.jobBatchSize"]) {
      return total;
    }
  }
}

export function noticeThreshold(noticeDays: readonly number[], daysLeft: number): number | null {
  const fits = noticeDays.filter((days) => days >= daysLeft);
  return fits.length === 0 ? null : Math.min(...fits);
}

export async function sendExpiringNotices(deps: Deps): Promise<number> {
  const now = deps.now();
  const batch = (await readSettings(deps.db, ["licenses.jobBatchSize"]))["licenses.jobBatchSize"];
  const noticeDaysByVendor = new Map<string, readonly number[]>();
  let sent = 0;
  let after = "";
  for (;;) {
    const rows = await deps.db
      .select({
        license: licenses,
        customerName: customers.name,
        planName: plans.name,
        productName: products.name,
      })
      .from(licenses)
      .innerJoin(
        customers,
        and(
          eq(customers.vendorId, licenses.vendorId),
          eq(customers.mode, licenses.mode),
          eq(customers.id, licenses.customerId),
        ),
      )
      .innerJoin(
        plans,
        and(
          eq(plans.vendorId, licenses.vendorId),
          eq(plans.productId, licenses.productId),
          eq(plans.mode, licenses.mode),
          eq(plans.id, licenses.planId),
        ),
      )
      .innerJoin(products, and(eq(products.vendorId, licenses.vendorId), eq(products.id, licenses.productId)))
      .where(
        and(
          eq(licenses.status, "active"),
          eq(licenses.term, "fixed"),
          gt(licenses.contractEndsAt, now),
          lte(licenses.contractEndsAt, addDays(now, NOTICE_DAYS_MAX)),
          gt(licenses.id, after),
        ),
      )
      .orderBy(asc(licenses.id))
      .limit(batch);
    for (const { license, customerName, planName, productName } of rows) {
      const endsAt = license.contractEndsAt as Date;
      if (!noticeDaysByVendor.has(license.vendorId)) {
        const settings = await readVendorSettings(deps.db, license.vendorId, ["license.expiringNoticeDays"]);
        noticeDaysByVendor.set(license.vendorId, settings["license.expiringNoticeDays"]);
      }
      const daysLeft = daysUntil(endsAt, now);
      const threshold = noticeThreshold(noticeDaysByVendor.get(license.vendorId) ?? [], daysLeft);
      if (threshold === null) {
        continue;
      }
      const emitted = await deps.db.transaction(async (tx) => {
        const noticeId = await emitNotice(tx, {
          type: "license.expiring",
          vendorId: license.vendorId,
          resellerId: license.resellerId,
          mode: modeOf(license.mode),
          subject: { type: "license", ref: license.id, name: customerName },
          dedupeKey: `license.expiring:${license.id}:${endsAt.toISOString()}:${threshold}`,
          data: { licenseId: license.id, productName, planName, daysLeft, endsAt: endsAt.toISOString() },
          at: now,
        });
        if (noticeId === null) {
          return false;
        }
        await mailRenewal(deps, tx, license, endsAt);
        await recordEvent(tx, SYSTEM, {
          action: "license.expiring",
          ...licenseEventBase(license, now),
          data: { licenseId: license.id, days: threshold, contractEndsAt: endsAt.toISOString() },
        });
        return true;
      });
      sent += emitted ? 1 : 0;
    }
    const last = rows.at(-1);
    if (rows.length < batch || !last) {
      return sent;
    }
    after = last.license.id;
  }
}
