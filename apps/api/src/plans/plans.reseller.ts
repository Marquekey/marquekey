import { RESELLER_TOPOLOGIES, type ResellerTopology } from "@marquekey/db/resellers";
import { defineMessage } from "@marquekey/i18n";
import { z } from "zod";
import { AppError } from "../infra/errors.ts";

const ResellerPlanMetadata = z.strictObject({
  reseller: z.strictObject({ topology: z.enum(RESELLER_TOPOLOGIES) }),
});

function invalidResellerPlan() {
  return new AppError(
    "invalid_request",
    defineMessage("metadata: a reseller plan says its topology in metadata.reseller.topology, tenant or server"),
    {},
    { setting: "metadata" },
  );
}

export function resellerTopologyOf(metadata: Record<string, unknown> | null): ResellerTopology {
  const parsed = ResellerPlanMetadata.safeParse(metadata);
  if (!parsed.success) {
    throw invalidResellerPlan();
  }
  return parsed.data.reseller.topology;
}

export function assertResellerPlanTerms(input: {
  licensingModel?: string | undefined;
  termDefault?: string | undefined;
}) {
  if (input.licensingModel === "floating") {
    throw new AppError("invalid_request", defineMessage("a reseller plan can not be floating"));
  }
  if (input.termDefault === "trial") {
    throw new AppError("invalid_request", defineMessage("a reseller plan can not be a trial"));
  }
}

export function assertLicensePlan(plan: { kind: string }) {
  if (plan.kind === "reseller") {
    throw new AppError(
      "invalid_request",
      defineMessage("a reseller plan delivers a certificate, not a license; assign it from the resellers"),
    );
  }
}
