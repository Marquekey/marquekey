import { licenses } from "@marquekey/db/licenses";
import { subscriptions } from "@marquekey/db/subscriptions";
import { daysUntil } from "@marquekey/platform/time";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { licenseMailContext, managersOf, sendCustomerMailOnce } from "../emails/emails.customer.ts";
import type { Deps } from "../infra/context.ts";
import { readSettings, vendorSetting } from "../infra/settings.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "./subscriptions.service.ts";

const LAST_DAY = 1;

export async function sendSubscriptionEndingNotices(deps: Deps): Promise<number> {
  const now = deps.now();
  const batch = (await readSettings(deps.db, ["licenses.jobBatchSize"]))["licenses.jobBatchSize"];
  const noticeDays = new Map<string, number>();
  let sent = 0;
  let after = "";
  for (;;) {
    const rows = await deps.db
      .select({ subscription: subscriptions, license: licenses })
      .from(subscriptions)
      .innerJoin(
        licenses,
        and(
          eq(licenses.vendorId, subscriptions.vendorId),
          eq(licenses.productId, subscriptions.productId),
          eq(licenses.mode, subscriptions.mode),
          eq(licenses.id, subscriptions.licenseId),
        ),
      )
      .where(
        and(
          eq(subscriptions.kind, "license"),
          eq(subscriptions.cancelAtPeriodEnd, true),
          inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
          gt(subscriptions.currentPeriodEnd, now),
          eq(licenses.status, "active"),
          gt(subscriptions.id, after),
        ),
      )
      .orderBy(asc(subscriptions.id))
      .limit(batch);
    for (const { subscription, license } of rows) {
      const endsAt = subscription.currentPeriodEnd;
      if (endsAt === null) {
        continue;
      }
      const days =
        noticeDays.get(license.vendorId) ??
        (await vendorSetting(deps.db, license.vendorId, "subscriptions.endingNoticeDays"));
      noticeDays.set(license.vendorId, days);
      const daysLeft = daysUntil(endsAt, now);
      if (daysLeft > days) {
        continue;
      }
      const stage = daysLeft <= LAST_DAY ? "last" : "early";
      const isSent = await deps.db.transaction(async (tx) => {
        const context = await licenseMailContext(tx, deps, license);
        if (!context) {
          return false;
        }
        return sendCustomerMailOnce(tx, deps, context, `${subscription.id}:${endsAt.toISOString()}:${stage}`, {
          key: "subscription_ending",
          recipients: await managersOf(tx, license),
          values: () => ({
            "subscription.endsAt": endsAt.toISOString().slice(0, 10),
            "portal.url": context.portalUrl,
          }),
        });
      });
      sent += isSent ? 1 : 0;
    }
    const last = rows.at(-1);
    if (rows.length < batch || !last) {
      return sent;
    }
    after = last.subscription.id;
  }
}
