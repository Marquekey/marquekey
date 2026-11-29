import { trialAbuseSignals } from "@marquekey/db/trials";
import { lt } from "drizzle-orm";
import type { Deps } from "../infra/context.ts";

export async function pruneAbuseSignals(deps: Deps): Promise<number> {
  const today = deps.now().toISOString().slice(0, 10);
  const removed = await deps.db
    .delete(trialAbuseSignals)
    .where(lt(trialAbuseSignals.day, today))
    .returning({ day: trialAbuseSignals.day });
  return removed.length;
}
