import { z } from "@hono/zod-openapi";
import { usageMeters } from "@marquekey/db/meters";
import { usageInvoiceItems, usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, inArray, notInArray } from "drizzle-orm";
import { capabilityStatus } from "../capabilities/capabilities.service.ts";
import { DISPUTE_MESSAGE_MAX, openDispute } from "../enterprise/metering/metering.dispute.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readVendorSettings, vendorSetting } from "../infra/settings.ts";
import { currenciesOf, periodCharge } from "../usage/usage.view.ts";
import { managerOf, type PortalRequest, portalBuyer, portalLicenseRow } from "./portal.service.ts";

const DISPUTE_EXAMPLE = "The peak of this period does not match our servers.";

export const DisputeInput = z
  .strictObject({ message: z.string().trim().min(1).max(DISPUTE_MESSAGE_MAX) })
  .openapi("PortalUsageDispute", { example: { message: DISPUTE_EXAMPLE } });

const PortalUsagePeriod = z.object({
  id: z.string(),
  meterKey: z.string(),
  meterLabel: z.string(),
  unitLabel: z.string().nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.string(),
  daily: z.record(z.string(), z.number()),
  observedMax: z.number(),
  billedValue: z.number(),
  estimated: z.boolean(),
  included: z.number(),
  prepaidQuantity: z.number(),
  overageUnits: z.number(),
  charge: z.number().int().nullable(),
  currency: z.string(),
  isDisputed: z.boolean(),
  isDisputeResolved: z.boolean(),
  canDispute: z.boolean(),
  invoices: z.array(z.object({ stripeInvoiceId: z.string(), amount: z.number().int() })),
});

export const PortalUsage = z
  .object({
    isShown: z.boolean(),
    canPreviewCharge: z.boolean(),
    isManager: z.boolean(),
    offlinePolicy: z.enum(["carry_last", "skip"]),
    current: z.array(PortalUsagePeriod),
    previous: z.array(PortalUsagePeriod),
  })
  .openapi("PortalUsage");

const LIVE = ["open", "closing"] as const;
const NOT_CHARGED: readonly string[] = ["skipped", "exported"];

export async function portalUsage(deps: Deps, request: PortalRequest, licenseId: string) {
  const portal = await portalBuyer(deps, request);
  const row = await portalLicenseRow(deps, portal, licenseId);
  const { license } = row;
  const isManager = portal.contacts.some(
    (contact) => contact.customerId === license.customerId && contact.portalRole === "manager",
  );
  const offlinePolicy = await vendorSetting(deps.db, license.vendorId, "metering.offlinePolicy");
  const empty = { isShown: false, canPreviewCharge: false, isManager, offlinePolicy, current: [], previous: [] };
  if (!(await vendorSetting(deps.db, license.vendorId, "portal.showUsage"))) {
    return empty;
  }
  const canPreviewCharge = (await capabilityStatus(deps, "usage.metering", license.vendorId)) === "enabled";
  const limits = await readVendorSettings(deps.db, license.vendorId, [
    "portal.usageLivePeriods",
    "portal.usagePreviousPeriods",
  ]);
  const where = (statuses: "live" | "closed") =>
    and(
      eq(usagePeriods.vendorId, license.vendorId),
      eq(usagePeriods.mode, license.mode),
      eq(usagePeriods.licenseId, license.id),
      statuses === "live" ? inArray(usagePeriods.status, [...LIVE]) : notInArray(usagePeriods.status, [...LIVE]),
    );
  const select = (statuses: "live" | "closed", limit: number) =>
    deps.db
      .select({ period: usagePeriods, meter: usageMeters })
      .from(usagePeriods)
      .innerJoin(
        usageMeters,
        and(
          eq(usageMeters.vendorId, usagePeriods.vendorId),
          eq(usageMeters.productId, usagePeriods.productId),
          eq(usageMeters.mode, usagePeriods.mode),
          eq(usageMeters.id, usagePeriods.meterId),
        ),
      )
      .where(where(statuses))
      .orderBy(desc(usagePeriods.startsAt), desc(usagePeriods.id))
      .limit(limit);
  const [current, previous] = await Promise.all([
    select("live", limits["portal.usageLivePeriods"]),
    select("closed", limits["portal.usagePreviousPeriods"]),
  ]);
  const all = [...current, ...previous];
  const currencies = await currenciesOf(
    deps.db,
    all.map((entry) => entry.period),
  );
  const items =
    all.length === 0
      ? []
      : await deps.db
          .select()
          .from(usageInvoiceItems)
          .where(
            and(
              eq(usageInvoiceItems.vendorId, license.vendorId),
              eq(usageInvoiceItems.mode, license.mode),
              inArray(
                usageInvoiceItems.usagePeriodId,
                all.map((entry) => entry.period.id),
              ),
            ),
          );
  const view = ({ period, meter }: (typeof all)[number]) => {
    const charge = periodCharge(period);
    return {
      id: period.id,
      meterKey: meter.key,
      meterLabel: meter.labels[portal.buyer.locale] ?? meter.labels.en ?? meter.key,
      unitLabel: meter.unitLabels[portal.buyer.locale] ?? meter.unitLabels.en ?? null,
      startsAt: period.startsAt.toISOString(),
      endsAt: period.endsAt.toISOString(),
      status: period.status,
      daily: period.daily,
      observedMax: period.observedMax,
      billedValue: period.overrideValue ?? period.observedMax,
      estimated: period.estimated,
      included: period.included,
      prepaidQuantity: period.prepaidQuantity,
      overageUnits: charge.overageUnits,
      charge: canPreviewCharge && !NOT_CHARGED.includes(period.status) ? charge.amount : null,
      currency: currencies.get(period.productId) ?? "usd",
      isDisputed: period.disputedAt !== null,
      isDisputeResolved: period.disputeResolvedAt !== null,
      canDispute:
        canPreviewCharge &&
        isManager &&
        period.disputedAt === null &&
        (LIVE as readonly string[]).includes(period.status),
      invoices: items
        .filter((item) => item.usagePeriodId === period.id)
        .map((item) => ({ stripeInvoiceId: item.stripeInvoiceId, amount: item.amount })),
    };
  };
  return { ...empty, isShown: true, canPreviewCharge, current: current.map(view), previous: previous.map(view) };
}

export async function disputePortalPeriod(deps: Deps, request: PortalRequest, periodId: string, message: string) {
  const portal = await portalBuyer(deps, request);
  const [found] = await deps.db
    .select({ licenseId: usagePeriods.licenseId })
    .from(usagePeriods)
    .where(
      and(
        eq(usagePeriods.vendorId, portal.host.vendorId),
        eq(usagePeriods.mode, portal.host.mode),
        eq(usagePeriods.id, periodId),
      ),
    );
  const missing = () => new AppError("not_found", defineMessage("usage period not found"));
  if (!found) {
    throw missing();
  }
  const row = await portalLicenseRow(deps, portal, found.licenseId).catch((error: unknown) => {
    throw error instanceof AppError && error.code === "not_found" ? missing() : error;
  });
  managerOf(portal, row);
  if (!(await vendorSetting(deps.db, row.license.vendorId, "portal.showUsage"))) {
    throw missing();
  }
  await openDispute(
    deps,
    { type: "store_customer", id: portal.buyer.id },
    {
      scope: { vendorId: row.license.vendorId, mode: portal.host.mode, resellerId: row.license.resellerId },
      periodId,
      message,
      customerName: row.customerName,
    },
  );
  const view = await portalUsage(deps, request, found.licenseId);
  return view;
}
