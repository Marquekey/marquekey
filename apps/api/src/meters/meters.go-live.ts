import { usageMeters } from "@marquekey/db/meters";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull } from "drizzle-orm";
import { capabilityStatus } from "../capabilities/capabilities.service.ts";
import type { Deps } from "../infra/context.ts";
import type { GoLiveCheck, GoLiveContext } from "../infra/go-live.ts";

async function hasUnpricedMeters(deps: Deps, { vendorId, product }: GoLiveContext) {
  const [row] = await deps.db
    .select({ id: usageMeters.id })
    .from(usageMeters)
    .where(
      and(
        eq(usageMeters.vendorId, vendorId),
        eq(usageMeters.productId, product.id),
        eq(usageMeters.mode, "live"),
        eq(usageMeters.status, "active"),
        isNull(usageMeters.unitAmount),
      ),
    )
    .limit(1);
  return row !== undefined;
}

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "meters_priced",
    owner: "meters",
    label: defineMessage("Every active meter has a price"),
    required: async (deps, context) =>
      (await capabilityStatus(deps, "usage.metering", context.vendorId)) === "enabled" &&
      (await hasUnpricedMeters(deps, context)),
    done: async (deps, context) => !(await hasUnpricedMeters(deps, context)),
  },
];
