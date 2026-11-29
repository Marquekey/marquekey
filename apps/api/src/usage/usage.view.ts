import type { Db, Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { storeSettings } from "@marquekey/db/store-settings";
import { stripeConnections } from "@marquekey/db/stripe";
import { usageInvoiceItems, usagePeriods, usageReports } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import type { Reach } from "../infra/scope.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { visibleLicenses } from "../licenses/licenses.view.ts";
import { overageAmount, periodUnitPrice } from "./usage.periods.ts";
import type { MeterRow, PeriodRow } from "./usage.rollup.ts";

export const PERIOD_NOT_FOUND = defineMessage("usage period not found");

const DEFAULT_CURRENCY = "usd";

export function projectedOverage(
  period: Pick<PeriodRow, "status" | "observedMax" | "overrideValue" | "included" | "prepaidQuantity" | "overageUnits">,
): number {
  if (period.status !== "open" && period.status !== "closing") {
    return period.overageUnits;
  }
  const value = period.overrideValue ?? period.observedMax;
  return Math.max(0, value - period.included - period.prepaidQuantity);
}

export function periodCharge(period: PeriodRow) {
  const unitPrice = periodUnitPrice(period);
  const overageUnits = projectedOverage(period);
  return {
    unitPrice,
    overageUnits,
    amount: unitPrice === null ? null : overageAmount(overageUnits, unitPrice),
  };
}

export async function currenciesOf(db: Db | Tx, rows: readonly Pick<PeriodRow, "vendorId" | "productId" | "mode">[]) {
  const result = new Map<string, string>();
  const [first] = rows;
  if (!first) {
    return result;
  }
  const found = await db
    .select({ productId: storeSettings.productId, currency: storeSettings.currency })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, first.vendorId),
        eq(storeSettings.mode, first.mode),
        inArray(storeSettings.productId, [...new Set(rows.map((row) => row.productId))]),
      ),
    );
  for (const row of found) {
    result.set(row.productId, row.currency);
  }
  return result;
}

type PeriodInvoice = { kind: string; stripeInvoiceId: string; stripeAccountId: string; amount: number; units: number };

export async function invoicesOf(db: Db | Tx, periodIds: readonly string[]) {
  const byPeriod = new Map<string, PeriodInvoice[]>();
  if (periodIds.length === 0) {
    return byPeriod;
  }
  const rows = await db
    .select({ item: usageInvoiceItems, accountId: stripeConnections.accountId })
    .from(usageInvoiceItems)
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, usageInvoiceItems.vendorId),
        eq(stripeConnections.id, usageInvoiceItems.stripeConnectionId),
      ),
    )
    .where(inArray(usageInvoiceItems.usagePeriodId, [...periodIds]));
  for (const { item: row, accountId } of rows) {
    const list = byPeriod.get(row.usagePeriodId) ?? [];
    list.push({
      kind: row.kind,
      stripeInvoiceId: row.stripeInvoiceId,
      stripeAccountId: accountId,
      amount: row.amount,
      units: row.units,
    });
    byPeriod.set(row.usagePeriodId, list);
  }
  return byPeriod;
}

export async function lateReportsOf(db: Db | Tx, vendorId: string, periodIds: readonly string[]) {
  const counts = new Map<string, number>();
  if (periodIds.length === 0) {
    return counts;
  }
  const settings = await readVendorSettings(db, vendorId, ["metering.lateReportGraceHours"]);
  const rows = await db.execute<{ periodId: string; total: string }>(sql`
    select p.id as "periodId", count(r.id)::text as total
    from ${usagePeriods} p
    join ${usageMeters} m on m.vendor_id = p.vendor_id and m.id = p.meter_id
    join ${activations} a on a.vendor_id = p.vendor_id and a.license_id = p.license_id
    join ${usageReports} r on r.vendor_id = p.vendor_id and r.mode = p.mode and r.activation_id = a.id
      and (r.usage ->> m.key) is not null
      and r.reported_at >= p.starts_at and r.reported_at < p.ends_at
      and r.received_at > p.ends_at + make_interval(hours => ${settings["metering.lateReportGraceHours"]}::int)
    where p.vendor_id = ${vendorId} and p.status <> 'open'
      and p.id in (${sql.join(
        periodIds.map((id) => sql`${id}`),
        sql`, `,
      )})
    group by p.id`);
  for (const row of rows) {
    counts.set(row.periodId, Number(row.total));
  }
  return counts;
}

export interface PeriodContext {
  meter: Pick<MeterRow, "key" | "labels" | "unitLabels" | "holdOnDispute">;
  currency: string | null;
  invoices: PeriodInvoice[];
  lateReports: number;
}

export function periodView(period: PeriodRow, context: PeriodContext) {
  const charge = periodCharge(period);
  return {
    id: period.id,
    licenseId: period.licenseId,
    meterId: period.meterId,
    meterKey: context.meter.key,
    meterLabels: context.meter.labels,
    meterUnitLabels: context.meter.unitLabels,
    subscriptionId: period.subscriptionId,
    startsAt: period.startsAt.toISOString(),
    endsAt: period.endsAt.toISOString(),
    status: period.status,
    billingPath: period.billingPath,
    daily: period.daily,
    observedMax: period.observedMax,
    estimated: period.estimated,
    included: period.included,
    prepaidQuantity: period.prepaidQuantity,
    overageUnits: charge.overageUnits,
    unitPrice: charge.unitPrice,
    charge: charge.amount,
    currency: context.currency ?? DEFAULT_CURRENCY,
    overrideValue: period.overrideValue,
    overrideReason: period.overrideReason,
    disputedAt: period.disputedAt?.toISOString() ?? null,
    disputeMessage: period.disputeMessage,
    disputeResolvedAt: period.disputeResolvedAt?.toISOString() ?? null,
    disputeResolution: period.disputeResolution,
    holdOnDispute: context.meter.holdOnDispute,
    anomalies: period.anomalies,
    invoices: context.invoices,
    lateReports: context.lateReports,
    closedAt: period.closedAt?.toISOString() ?? null,
  };
}

export type PeriodView = ReturnType<typeof periodView>;

export async function viewsOf(db: Db | Tx, rows: readonly { period: PeriodRow; meter: MeterRow }[]) {
  const currencies = await currenciesOf(
    db,
    rows.map((row) => row.period),
  );
  const invoices = await invoicesOf(
    db,
    rows.map((row) => row.period.id),
  );
  const [first] = rows;
  const lateReports =
    first === undefined
      ? new Map<string, number>()
      : await lateReportsOf(
          db,
          first.period.vendorId,
          rows.map((row) => row.period.id),
        );
  return rows.map((row) =>
    periodView(row.period, {
      meter: row.meter,
      currency: currencies.get(row.period.productId) ?? null,
      invoices: invoices.get(row.period.id) ?? [],
      lateReports: lateReports.get(row.period.id) ?? 0,
    }),
  );
}

export async function viewOf(db: Db | Tx, period: PeriodRow, meter: MeterRow): Promise<PeriodView> {
  const [view] = await viewsOf(db, [{ period, meter }]);
  if (!view) {
    throw new AppError("not_found", PERIOD_NOT_FOUND);
  }
  return view;
}

export async function visiblePeriod(
  db: Db | Tx,
  principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "resellerId" | "productIds">,
  id: string,
  lock?: "update",
  reach: Reach = "write",
) {
  const query = db
    .select({ period: usagePeriods, meter: usageMeters, license: licenses })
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
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, usagePeriods.vendorId),
        eq(licenses.productId, usagePeriods.productId),
        eq(licenses.mode, usagePeriods.mode),
        eq(licenses.id, usagePeriods.licenseId),
      ),
    )
    .where(and(visibleLicenses(principal, reach), eq(usagePeriods.id, id)));
  const [row] = lock ? await query.for(lock, { of: usagePeriods }) : await query;
  if (!row) {
    throw new AppError("not_found", PERIOD_NOT_FOUND);
  }
  return row;
}
