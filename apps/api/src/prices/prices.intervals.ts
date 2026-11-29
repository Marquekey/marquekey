import { z } from "@hono/zod-openapi";
import type { Tx } from "@marquekey/db";
import { planStoreTerms, storePlans } from "@marquekey/db/store-pricing";
import { INTERVALS, type StoreInterval } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { AppError } from "../infra/errors.ts";
import { renderSource } from "../infra/i18n.ts";
import type { StoreScope } from "./prices.scope.ts";

const DISCOUNT_PERCENT_MAX = 90;

export const StoreIntervalsSchema = z
  .array(
    z.strictObject({
      interval: z.enum(INTERVALS),
      discountPercent: z.number().int().min(0).max(DISCOUNT_PERCENT_MAX),
      enabled: z.boolean(),
    }),
  )
  .min(1)
  .max(INTERVALS.length)
  .superRefine((entries, context) => {
    if (new Set(entries.map((entry) => entry.interval)).size !== entries.length) {
      context.addIssue({ code: "custom", message: renderSource(defineMessage("each billing period appears once")) });
    }
    if (!entries.some((entry) => entry.enabled)) {
      context.addIssue({
        code: "custom",
        message: renderSource(defineMessage("at least one billing period is enabled")),
      });
    }
  })
  .openapi("StoreIntervals");

export async function assertIntervalsNotInUse(tx: Tx, scope: StoreScope, intervals: readonly StoreInterval[]) {
  const disabled = intervals.filter((entry) => !entry.enabled).map((entry) => entry.interval);
  if (disabled.length === 0) {
    return;
  }
  const [preset] = await tx
    .select({ id: storePlans.id })
    .from(storePlans)
    .where(
      and(
        eq(storePlans.vendorId, scope.vendorId),
        eq(storePlans.productId, scope.productId),
        eq(storePlans.mode, scope.mode),
        inArray(storePlans.defaultInterval, disabled),
      ),
    )
    .limit(1);
  const [terms] = await tx
    .select({ planId: planStoreTerms.planId })
    .from(planStoreTerms)
    .where(
      and(
        eq(planStoreTerms.vendorId, scope.vendorId),
        eq(planStoreTerms.productId, scope.productId),
        eq(planStoreTerms.mode, scope.mode),
        isNotNull(planStoreTerms.offlineMinInterval),
        inArray(planStoreTerms.offlineMinInterval, disabled),
      ),
    )
    .limit(1);
  if (preset || terms) {
    throw new AppError(
      "interval_unavailable",
      defineMessage("a store plan or the offline minimum still uses a billing period you are turning off"),
    );
  }
}
