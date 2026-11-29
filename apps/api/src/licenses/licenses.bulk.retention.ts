import { licenseBulkOperations } from "@marquekey/db/licenses";
import { daysBefore } from "@marquekey/platform/time";
import { and, inArray, lt } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";
import { readSettings } from "../infra/settings.ts";

export async function pruneBulkOperations(deps: Deps): Promise<number> {
  const days = (await readSettings(deps.db, ["licenses.bulkRetentionDays"]))["licenses.bulkRetentionDays"];
  const removed = await deps.db
    .delete(licenseBulkOperations)
    .where(
      and(
        inArray(licenseBulkOperations.status, ["previewed", "completed"]),
        lt(licenseBulkOperations.createdAt, daysBefore(deps.now(), days)),
      ),
    )
    .returning({ id: licenseBulkOperations.id });
  return removed.length;
}
