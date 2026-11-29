import { emailOutbox } from "@marquekey/db/emails";
import { daysBefore } from "@marquekey/platform/time";
import { and, inArray, lt } from "drizzle-orm";
import { inBatches } from "../infra/batches.ts";
import type { BaseDeps } from "../infra/context.ts";
import { readSettings } from "../infra/settings.ts";

export async function purgeOutbox(deps: Pick<BaseDeps, "db" | "now">) {
  const settings = await readSettings(deps.db, ["emails.outboxRetentionDays", "emails.purgeBatchSize"]);
  const batch = settings["emails.purgeBatchSize"];
  const before = daysBefore(deps.now(), settings["emails.outboxRetentionDays"]);
  return inBatches(batch, async () => {
    const old = await deps.db
      .select({ id: emailOutbox.id })
      .from(emailOutbox)
      .where(and(inArray(emailOutbox.status, ["sent", "failed", "suppressed_test"]), lt(emailOutbox.createdAt, before)))
      .limit(batch);
    if (old.length > 0) {
      await deps.db.delete(emailOutbox).where(
        inArray(
          emailOutbox.id,
          old.map((row) => row.id),
        ),
      );
    }
    return old.length;
  });
}
