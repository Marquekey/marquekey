import { customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { startOfUtcMonth } from "@marquekey/platform/time";
import { and, asc, desc, gt, gte, inArray, sql } from "drizzle-orm";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import {
  currenciesOf,
  joinedPeriods,
  LICENSE_CUSTOMER,
  PERIOD_LICENSE,
  PERIOD_METER,
  scopeOf,
} from "./usage.export.ts";
import { periodChargeSql } from "./usage.periods.ts";

const DEFAULT_MONTHS = 6;

interface MonthTotal {
  month: string;
  currency: string;
  overageUnits: number;
  charge: number;
  invoicedCharge: number;
}

const REPORTED_STATUSES = ["billing", "invoiced", "exported", "failed", "closing", "open"] as const;

export async function usageReport(
  deps: Deps,
  principal: Principal,
  request: { productId?: string | undefined; months?: number | undefined },
) {
  if (request.productId !== undefined) {
    await ownedProduct(deps.db, principal, request.productId);
  }
  const [limits, instance] = await Promise.all([
    readVendorSettings(deps.db, principal.vendorId, ["usage.reportTopLicenses", "usage.reportAnomalyRows"]),
    readSettings(deps.db, ["usage.reportMaxMonths"]),
  ]);
  const maxMonths = instance["usage.reportMaxMonths"];
  const window = request.months ?? Math.min(DEFAULT_MONTHS, maxMonths);
  if (window > maxMonths) {
    throw new AppError("invalid_request", defineMessage("months cannot be more than {max}"), { max: maxMonths });
  }
  const from = startOfUtcMonth(deps.now(), -(window - 1));
  const currencies = await currenciesOf(deps.db, principal);
  const reported = and(
    scopeOf(principal, request.productId),
    gte(usagePeriods.startsAt, from),
    gt(usagePeriods.overageUnits, 0),
    inArray(usagePeriods.status, [...REPORTED_STATUSES]),
  );
  const charge = periodChargeSql();
  const overageUnits = sql`sum(${usagePeriods.overageUnits})`.mapWith(Number);
  const charged = sql`sum(${charge})`.mapWith(Number);
  const month = sql<string>`to_char(${usagePeriods.startsAt} at time zone 'UTC', 'YYYY-MM')`;
  const invoicedCharge = sql`coalesce(sum(${charge}) filter (where ${usagePeriods.status} = 'invoiced'), 0)`;
  const [totals, top] = await Promise.all([
    deps.db
      .select({
        month,
        productId: usagePeriods.productId,
        overageUnits,
        charge: charged,
        invoicedCharge: invoicedCharge.mapWith(Number),
      })
      .from(usagePeriods)
      .innerJoin(usageMeters, PERIOD_METER)
      .innerJoin(licenses, PERIOD_LICENSE)
      .innerJoin(customers, LICENSE_CUSTOMER)
      .where(reported)
      .groupBy(month, usagePeriods.productId),
    deps.db
      .select({
        licenseId: usagePeriods.licenseId,
        customerName: customers.name,
        productId: usagePeriods.productId,
        meterKey: usageMeters.key,
        overageUnits,
        charge: charged,
      })
      .from(usagePeriods)
      .innerJoin(usageMeters, PERIOD_METER)
      .innerJoin(licenses, PERIOD_LICENSE)
      .innerJoin(customers, LICENSE_CUSTOMER)
      .where(reported)
      .groupBy(usagePeriods.licenseId, customers.name, usagePeriods.productId, usageMeters.key)
      .orderBy(desc(charged), desc(overageUnits), asc(usagePeriods.licenseId), asc(usageMeters.key))
      .limit(limits["usage.reportTopLicenses"]),
  ]);
  const byMonth = new Map<string, MonthTotal>();
  for (const row of totals) {
    const currency = currencies.get(row.productId) ?? "usd";
    const key = `${row.month}:${currency}`;
    const total = byMonth.get(key) ?? { month: row.month, currency, overageUnits: 0, charge: 0, invoicedCharge: 0 };
    total.overageUnits += row.overageUnits;
    total.charge += row.charge;
    total.invoicedCharge += row.invoicedCharge;
    byMonth.set(key, total);
  }
  const topLicenses = top.map((row) => ({ ...row, currency: currencies.get(row.productId) ?? "usd" }));
  const flagged = await joinedPeriods(deps.db)
    .where(
      and(
        scopeOf(principal, request.productId),
        inArray(usagePeriods.status, ["open", "closing"]),
        sql`jsonb_array_length(${usagePeriods.anomalies}) > 0`,
      ),
    )
    .orderBy(desc(usagePeriods.endsAt), asc(usagePeriods.id))
    .limit(limits["usage.reportAnomalyRows"]);
  const anomalies = flagged.flatMap(({ period, meterKey, customerName }) =>
    period.anomalies.map((anomaly) => ({
      periodId: period.id,
      licenseId: period.licenseId,
      customerName,
      meterKey,
      kind: anomaly.kind,
      at: anomaly.at,
      detail: anomaly.detail ?? {},
    })),
  );
  return {
    from: from.toISOString(),
    window,
    maxMonths,
    months: [...byMonth.values()].sort((a, b) => `${a.month}:${a.currency}`.localeCompare(`${b.month}:${b.currency}`)),
    topLicenses,
    anomalies: anomalies.sort((a, b) => (a.at < b.at ? 1 : -1)),
  };
}
