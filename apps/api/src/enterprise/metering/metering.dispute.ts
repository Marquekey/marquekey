import { usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import { principalActor, recordEvent } from "../../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../../capabilities/capabilities.service.ts";
import type { Actor, Deps, Principal } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import type { LicenseRow } from "../../licenses/licenses.documents.ts";
import { licenseEventBase } from "../../licenses/licenses.view.ts";
import { emitNotice, modeOf } from "../../notifications/notifications.service.ts";
import { hasOpenDispute } from "../../usage/usage.hold.ts";
import { viewOf, visiblePeriod } from "../../usage/usage.view.ts";
import { applyOverride, assertEditable, NOT_EDITABLE } from "./metering.override.ts";

export const DISPUTE_MESSAGE_MAX = 2_000;

export interface DisputeInput {
  resolution: "keep" | "override";
  value?: number | undefined;
  reason: string;
}

export async function openDispute(
  deps: Deps,
  actor: Actor,
  input: {
    scope: Pick<Principal, "vendorId" | "mode" | "resellerId">;
    periodId: string;
    message: string;
    customerName: string;
  },
) {
  await assertCapabilityEnabled(deps, "usage.metering", input.scope.vendorId);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const { period, meter, license } = await visiblePeriod(
      tx,
      { ...input.scope, apiKey: null, productIds: null },
      input.periodId,
      "update",
    );
    if (period.status !== "open" && period.status !== "closing") {
      throw NOT_EDITABLE();
    }
    if (period.disputedAt !== null) {
      throw new AppError("dispute_exists", defineMessage("This usage period already has a dispute"));
    }
    await tx
      .update(usagePeriods)
      .set({ disputedAt: now, disputeMessage: input.message })
      .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)));
    await recordEvent(tx, actor, {
      action: "usage.disputed",
      ...licenseEventBase(license, now),
      data: { periodId: period.id, meterId: meter.id, meterKey: meter.key, message: input.message },
    });
    await emitNotice(tx, {
      type: "usage.disputed",
      vendorId: period.vendorId,
      resellerId: license.resellerId,
      mode: modeOf(license.mode),
      subject: { type: "license", ref: license.id, name: input.customerName },
      data: { licenseId: license.id, periodId: period.id, meterKey: meter.key, message: input.message },
      dedupeKey: `usage.disputed:${period.id}`,
      at: now,
    });
    return { periodId: period.id, licenseId: license.id };
  });
}

export async function resolveDispute(deps: Deps, principal: Principal, id: string, input: DisputeInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const located = await visiblePeriod(tx, principal, id, "update");
    let { period } = located;
    if (!hasOpenDispute(period)) {
      throw new AppError("invalid_transition", defineMessage("this usage period has no open dispute"));
    }
    if (input.resolution === "override") {
      if (input.value === undefined) {
        throw new AppError(
          "invalid_request",
          defineMessage("value: send the usage to bill when you override"),
          {},
          { setting: "value" },
        );
      }
      assertEditable(located);
      period = await applyOverride(tx, deps, principal, located, { value: input.value, reason: input.reason });
    }
    const [resolved] = await tx
      .update(usagePeriods)
      .set({ disputeResolvedAt: now, disputeResolution: input.reason })
      .where(and(eq(usagePeriods.vendorId, period.vendorId), eq(usagePeriods.id, period.id)))
      .returning();
    period = resolved ?? period;
    await recordEvent(tx, principalActor(principal), {
      action: "usage.dispute_resolved",
      ...licenseEventBase(located.license as LicenseRow, now),
      data: {
        periodId: period.id,
        meterId: period.meterId,
        resolution: input.resolution,
        value: input.value ?? null,
        reason: input.reason,
      },
    });
    return viewOf(tx, period, located.meter);
  });
}
