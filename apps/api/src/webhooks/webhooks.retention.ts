import { vendors } from "@marquekey/db/vendors";
import { DELIVERY_STATUS, webhookDeliveries, webhooks } from "@marquekey/db/webhooks";
import { daysBefore } from "@marquekey/platform/time";
import { and, eq, inArray, isNotNull, lt } from "drizzle-orm";
import { inBatches } from "../infra/batches.ts";
import type { BaseDeps } from "../infra/context.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";

export async function clearExpiredPreviousSecrets(deps: Pick<BaseDeps, "db" | "now">) {
  await deps.db
    .update(webhooks)
    .set({ previousSecretEnc: null, previousSecretUntil: null })
    .where(and(isNotNull(webhooks.previousSecretUntil), lt(webhooks.previousSecretUntil, deps.now())));
}

export async function purgeWebhookDeliveries(deps: Pick<BaseDeps, "db" | "now">) {
  const now = deps.now();
  const { "webhooks.purgeBatchSize": batch } = await readSettings(deps.db, ["webhooks.purgeBatchSize"]);
  const vendorIds = await deps.db.select({ id: vendors.id }).from(vendors);
  let removed = 0;
  for (const { id } of vendorIds) {
    const { "webhooks.deliveryRetentionDays": days } = await readVendorSettings(deps.db, id, [
      "webhooks.deliveryRetentionDays",
    ]);
    removed += await inBatches(batch, async () => {
      const old = await deps.db
        .select({ id: webhookDeliveries.id })
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.vendorId, id),
            inArray(webhookDeliveries.status, [DELIVERY_STATUS.delivered, DELIVERY_STATUS.dead]),
            lt(webhookDeliveries.createdAt, daysBefore(now, days)),
          ),
        )
        .limit(batch);
      if (old.length > 0) {
        await deps.db.delete(webhookDeliveries).where(
          and(
            eq(webhookDeliveries.vendorId, id),
            inArray(
              webhookDeliveries.id,
              old.map((row) => row.id),
            ),
          ),
        );
      }
      return old.length;
    });
  }
  return removed;
}
