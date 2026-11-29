import { plans } from "@marquekey/db/plans";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull } from "drizzle-orm";
import type { GoLiveCheck } from "../infra/go-live.ts";

export const goLiveChecks: readonly GoLiveCheck[] = [
  {
    id: "live_plan",
    owner: "plans",
    label: defineMessage("At least one plan exists in live mode"),
    required: async () => true,
    done: async (deps, { vendorId, product }) => {
      const [row] = await deps.db
        .select({ id: plans.id })
        .from(plans)
        .where(
          and(
            eq(plans.vendorId, vendorId),
            eq(plans.productId, product.id),
            eq(plans.mode, "live"),
            isNull(plans.resellerId),
            eq(plans.isSystem, false),
            isNull(plans.archivedAt),
          ),
        )
        .limit(1);
      return row !== undefined;
    },
  },
];
