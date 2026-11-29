import { chatMessages } from "@marquekey/db/chat-integrations";
import { vendors } from "@marquekey/db/vendors";
import { daysBefore } from "@marquekey/platform/time";
import { and, eq, inArray, lt } from "drizzle-orm";
import { inBatches } from "../infra/batches.ts";
import type { BaseDeps } from "../infra/context.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";

export async function purgeChatMessages(deps: Pick<BaseDeps, "db" | "now">) {
  const now = deps.now();
  const { "chat.purgeBatchSize": batch } = await readSettings(deps.db, ["chat.purgeBatchSize"]);
  const vendorIds = await deps.db.select({ id: vendors.id }).from(vendors);
  let removed = 0;
  for (const { id } of vendorIds) {
    const { "chat.messageRetentionDays": days } = await readVendorSettings(deps.db, id, ["chat.messageRetentionDays"]);
    removed += await inBatches(batch, async () => {
      const old = await deps.db
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(
          and(
            eq(chatMessages.vendorId, id),
            inArray(chatMessages.status, ["sent", "dead"]),
            lt(chatMessages.createdAt, daysBefore(now, days)),
          ),
        )
        .limit(batch);
      if (old.length > 0) {
        await deps.db.delete(chatMessages).where(
          and(
            eq(chatMessages.vendorId, id),
            inArray(
              chatMessages.id,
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
