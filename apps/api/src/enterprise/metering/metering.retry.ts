import { usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import { principalActor, recordEvent } from "../../audit/audit.service.ts";
import type { Deps, Principal } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { licenseEventBase } from "../../licenses/licenses.view.ts";
import { viewOf, visiblePeriod } from "../../usage/usage.view.ts";

export async function retryPeriod(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const located = await visiblePeriod(tx, principal, id, "update");
    if (located.period.status !== "failed") {
      throw new AppError("invalid_transition", defineMessage("only a failed usage period can be retried"));
    }
    const [period] = await tx
      .update(usagePeriods)
      .set({ status: located.period.billingPath === null ? "closing" : "billing", closedAt: null })
      .where(and(eq(usagePeriods.vendorId, located.period.vendorId), eq(usagePeriods.id, located.period.id)))
      .returning();
    const retried = period ?? located.period;
    await recordEvent(tx, principalActor(principal), {
      action: "usage.retried",
      ...licenseEventBase(located.license, now),
      data: { periodId: retried.id, meterId: retried.meterId },
    });
    return viewOf(tx, retried, located.meter);
  });
}
