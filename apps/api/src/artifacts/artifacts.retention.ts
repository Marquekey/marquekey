import { artifactDownloads } from "@marquekey/db/artifacts";
import { vendors } from "@marquekey/db/vendors";
import { daysBefore } from "@marquekey/platform/time";
import { and, eq, inArray, lt } from "drizzle-orm";
import { inBatches } from "../infra/batches.ts";
import type { BaseDeps } from "../infra/context.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";

export async function purgeArtifactDownloads(deps: Pick<BaseDeps, "db" | "now">) {
  const now = deps.now();
  const { "artifacts.purgeBatchSize": batch } = await readSettings(deps.db, ["artifacts.purgeBatchSize"]);
  const vendorIds = await deps.db.select({ id: vendors.id }).from(vendors);
  let removed = 0;
  for (const { id } of vendorIds) {
    const { "artifacts.downloadLogRetentionDays": days } = await readVendorSettings(deps.db, id, [
      "artifacts.downloadLogRetentionDays",
    ]);
    removed += await inBatches(batch, async () => {
      const old = await deps.db
        .select({ id: artifactDownloads.id })
        .from(artifactDownloads)
        .where(and(eq(artifactDownloads.vendorId, id), lt(artifactDownloads.createdAt, daysBefore(now, days))))
        .limit(batch);
      if (old.length > 0) {
        await deps.db.delete(artifactDownloads).where(
          and(
            eq(artifactDownloads.vendorId, id),
            inArray(
              artifactDownloads.id,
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
