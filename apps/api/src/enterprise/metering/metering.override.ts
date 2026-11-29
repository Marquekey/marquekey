import { usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import { principalActor, recordEvent } from "../../audit/audit.service.ts";
import type { Deps, Principal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { licenseEventBase } from "../../licenses/licenses.view.ts";
import type { PeriodRow } from "../../usage/usage.rollup.ts";
import { viewOf, visiblePeriod } from "../../usage/usage.view.ts";

type Located = Awaited<ReturnType<typeof visiblePeriod>>;

const EDITABLE = new Set(["open", "closing"]);

export const NOT_EDITABLE = () =>
  new AppError("period_not_editable", defineMessage("The usage period is already invoiced or exported"));

function overageWith(period: PeriodRow, value: number | null): number {
  return Math.max(0, (value ?? period.observedMax) - period.included - period.prepaidQuantity);
}

export function assertEditable(located: Located) {
  if (!EDITABLE.has(located.period.status)) {
    throw NOT_EDITABLE();
  }
}

export async function applyOverride(
  tx: Tx,
  deps: Pick<Deps, "now">,
  principal: Principal,
  located: Located,
  input: { value: number; reason: string },
) {
  const now = deps.now();
  const [updated] = await tx
    .update(usagePeriods)
    .set({
      overrideValue: input.value,
      overrideReason: input.reason,
      overriddenBy: principal.apiKey || principal.breakGlass || principal.resellerId ? null : principal.userId,
      overageUnits: overageWith(located.period, input.value),
    })
    .where(and(eq(usagePeriods.vendorId, located.period.vendorId), eq(usagePeriods.id, located.period.id)))
    .returning();
  const period = updated ?? located.period;
  await recordEvent(tx, principalActor(principal), {
    action: "usage.overridden",
    ...licenseEventBase(located.license, now),
    data: {
      periodId: period.id,
      meterId: period.meterId,
      value: input.value,
      observedMax: period.observedMax,
      reason: input.reason,
    },
  });
  return period;
}

export async function overridePeriod(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { value: number; reason: string },
) {
  return deps.db.transaction(async (tx) => {
    const located = await visiblePeriod(tx, principal, id, "update");
    assertEditable(located);
    const period = await applyOverride(tx, deps, principal, located, input);
    return viewOf(tx, period, located.meter);
  });
}

export async function removeOverride(deps: Deps, principal: Principal, id: string) {
  return deps.db.transaction(async (tx) => {
    const located = await visiblePeriod(tx, principal, id, "update");
    assertEditable(located);
    let { period } = located;
    if (period.overrideValue !== null) {
      const now = deps.now();
      const [cleared] = await tx
        .update(usagePeriods)
        .set({
          overrideValue: null,
          overrideReason: null,
          overriddenBy: null,
          overageUnits: overageWith(period, null),
        })
        .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)))
        .returning();
      period = cleared ?? period;
      await recordEvent(tx, principalActor(principal), {
        action: "usage.override_removed",
        ...licenseEventBase(located.license, now),
        data: {
          periodId: period.id,
          meterId: period.meterId,
          observedMax: period.observedMax,
          previousValue: located.period.overrideValue,
        },
      });
    }
    return viewOf(tx, period, located.meter);
  });
}
