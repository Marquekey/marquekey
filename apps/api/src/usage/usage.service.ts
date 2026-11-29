import { type UsageSource, usageDailyPeaks, usageReports } from "@marquekey/db/usage";
import { newId } from "@marquekey/platform/ids";
import { startOfUtcDay } from "@marquekey/platform/time";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { Actor, Tx } from "../infra/context.ts";
import { canonicalJson } from "../infra/json.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import type { PendingLimits } from "./usage.limits.ts";

export interface UsageReportInput {
  vendorId: string;
  productId: string;
  mode: string;
  activationId: string;
  reportedAt: Date;
  receivedAt: Date;
  source: UsageSource;
  usage: Record<string, number>;
  version: string | null;
}

async function recordDailyPeaks(tx: Tx, license: LicenseRow, input: UsageReportInput) {
  const day = startOfUtcDay(input.reportedAt);
  const rows = Object.entries(input.usage)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .filter(([, value]) => Number.isFinite(value))
    .map(([key, value]) => ({
      vendorId: input.vendorId,
      productId: input.productId,
      mode: input.mode,
      resellerId: license.resellerId,
      activationId: input.activationId,
      key,
      day,
      peak: String(value),
    }));
  if (rows.length === 0) {
    return;
  }
  await tx
    .insert(usageDailyPeaks)
    .values(rows)
    .onConflictDoUpdate({
      target: [
        usageDailyPeaks.vendorId,
        usageDailyPeaks.mode,
        usageDailyPeaks.activationId,
        usageDailyPeaks.key,
        usageDailyPeaks.day,
      ],
      set: { peak: sql`greatest(${usageDailyPeaks.peak}, excluded.peak)` },
    });
}

export async function recordUsageReport(
  tx: Tx,
  actor: Actor,
  license: LicenseRow,
  input: UsageReportInput,
): Promise<PendingLimits | null> {
  const [previous] = await tx
    .select({ usage: usageReports.usage })
    .from(usageReports)
    .where(
      and(
        eq(usageReports.vendorId, input.vendorId),
        eq(usageReports.activationId, input.activationId),
        gte(usageReports.receivedAt, startOfUtcDay(input.receivedAt)),
      ),
    )
    .orderBy(desc(usageReports.reportedAt), desc(usageReports.id))
    .limit(1);
  const id = newId("urp_", input.receivedAt);
  await tx.insert(usageReports).values({ id, ...input });
  await recordDailyPeaks(tx, license, input);
  if (previous && canonicalJson(previous.usage) === canonicalJson(input.usage)) {
    return null;
  }
  await recordEvent(tx, actor, {
    action: "usage.reported",
    ...licenseEventBase(license, input.receivedAt),
    data: { activationId: input.activationId, usage: input.usage, source: input.source },
  });
  const { vendorId, productId, mode, id: licenseId } = license;
  return { ref: { vendorId, productId, mode, id: licenseId }, at: input.receivedAt };
}
