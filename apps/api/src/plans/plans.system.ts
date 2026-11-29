import type { Tx } from "@marquekey/db";
import { plans } from "@marquekey/db/plans";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { AppError } from "../infra/errors.ts";
import { readVendorSettings } from "../infra/settings.ts";

export const CUSTOM_PLAN_SLUG = "custom";

export async function insertCustomPlans(
  tx: Tx,
  scope: { vendorId: string; productId: string },
  modes: readonly string[],
  now: Date,
) {
  const defaults = await readVendorSettings(tx, scope.vendorId, [
    "documents.defaultSeconds",
    "documents.graceDefaultSeconds",
  ]);
  await tx.insert(plans).values(
    modes.map((mode) => ({
      id: newId("plan_", now),
      ...scope,
      mode,
      slug: CUSTOM_PLAN_SLUG,
      name: "Custom",
      isSystem: true,
      sellable: false,
      maxActivations: 1,
      documentSeconds: defaults["documents.defaultSeconds"],
      graceSeconds: defaults["documents.graceDefaultSeconds"],
      createdAt: now,
      updatedAt: now,
    })),
  );
}

export function systemPlan() {
  return new AppError("system_plan", defineMessage("the custom plan is managed by the system"));
}
