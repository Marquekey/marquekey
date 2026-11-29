import { platformStripeEvents, vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { addDays, daysBefore } from "@marquekey/platform/time";
import { and, eq, inArray, isNotNull, lt, or } from "drizzle-orm";
import { refreshActiveLicenses } from "../cloud-plans/cloud-plans.snapshot.ts";
import { dunningDaysOf } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Deps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { instanceSetting } from "../infra/settings.ts";
import { applySubscription, LIVE_STATUSES, readBillingSettings, stripeClientOf } from "./cloud-billing.service.ts";

export async function sweepSubscriptions(deps: Deps): Promise<"skipped" | "swept"> {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    return "skipped";
  }
  const now = deps.now();
  const retentionDays = await instanceSetting(deps.db, "billing.platformEvents.retentionDays");
  await deps.db.delete(platformStripeEvents).where(lt(platformStripeEvents.receivedAt, daysBefore(now, retentionDays)));
  const incompleteRetryDays = await instanceSetting(deps.db, "billing.incompleteRetryDays");
  const settings = await readBillingSettings(deps.db);
  if (!settings?.stripeSecretKeyEnc) {
    return "skipped";
  }
  const stripe = await stripeClientOf(deps, settings.stripeSecretKeyEnc);
  const dunning = await dunningDaysOf(deps.db);
  if (dunning.isMisconfigured) {
    deps.log("cloud.billing.dunning_misconfigured", {
      readOnlyAfterDays: dunning.readOnlyAfterDays,
      cancelAfterDays: dunning.cancelAfterDays,
    });
  }
  const due = await deps.db
    .select({
      vendorId: vendorSubscriptions.vendorId,
      subscriptionId: vendorSubscriptions.stripeSubscriptionId,
      pastDueSince: vendorSubscriptions.pastDueSince,
    })
    .from(vendorSubscriptions)
    .where(
      and(
        isNotNull(vendorSubscriptions.stripeSubscriptionId),
        inArray(vendorSubscriptions.status, [...LIVE_STATUSES]),
        or(
          eq(vendorSubscriptions.status, "past_due"),
          lt(vendorSubscriptions.currentPeriodEnd, now),
          and(
            eq(vendorSubscriptions.status, "incomplete"),
            lt(vendorSubscriptions.updatedAt, daysBefore(now, incompleteRetryDays)),
          ),
        ),
      ),
    );
  for (const row of due) {
    if (!row.subscriptionId) {
      continue;
    }
    try {
      const scoped = await withVendor(deps, row.vendorId);
      const readAt = deps.now();
      const subscription = await stripe.getSubscription(row.subscriptionId);
      const applied = await scoped.db.transaction((tx) => applySubscription(tx, row.vendorId, subscription, readAt));
      let isPlanChanged = applied.isPlanChanged;
      const isCancelDue =
        subscription.status === "past_due" &&
        row.pastDueSince !== null &&
        readAt >= addDays(row.pastDueSince, dunning.cancelAfterDays);
      if (isCancelDue) {
        const canceledAt = deps.now();
        const canceled = await stripe.cancelSubscription(
          subscription.id,
          { prorate: false, invoice_now: false },
          `dunning-${subscription.id}`,
        );
        const afterCancel = await scoped.db.transaction((tx) =>
          applySubscription(tx, row.vendorId, canceled, canceledAt),
        );
        isPlanChanged ||= afterCancel.isPlanChanged;
      }
      if (isPlanChanged) {
        await refreshActiveLicenses(deps, row.vendorId);
      }
    } catch (error) {
      deps.log("cloud.billing.sweep_failed", { vendorId: row.vendorId, error: String(error) });
    }
  }
  return "swept";
}
