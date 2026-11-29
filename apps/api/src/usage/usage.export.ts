import type { Db } from "@marquekey/db";
import { customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { usageMeters } from "@marquekey/db/meters";
import { storeSettings } from "@marquekey/db/store-settings";
import { usagePeriods } from "@marquekey/db/usage";
import { and, asc, eq, gt, inArray, lt, type SQL } from "drizzle-orm";
import type { Deps, Principal } from "../infra/context.ts";
import { ownedProduct } from "../infra/products.ts";
import { resellerVisible } from "../infra/scope.ts";
import { readSettings } from "../infra/settings.ts";
import { overageAmount, periodUnitPrice } from "./usage.periods.ts";

export const EXPORT_FORMATS = ["csv", "jsonl"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const EXPORT_COLUMNS = [
  "licenseId",
  "customerId",
  "productId",
  "meterId",
  "meterKey",
  "periodId",
  "startsAt",
  "endsAt",
  "status",
  "estimated",
  "observedMax",
  "overrideValue",
  "included",
  "prepaidQuantity",
  "overageUnits",
  "unitAmount",
  "currency",
  "charge",
] as const;

export type ExportRow = Record<(typeof EXPORT_COLUMNS)[number], string | number | boolean | null>;

const FORMULA_START = /^[=+\-@\t\r]/;

export function scopeOf(
  principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "resellerId" | "productIds">,
  productId?: string | undefined,
) {
  const ids = principal.productIds;
  return and(
    eq(usagePeriods.vendorId, principal.vendorId),
    eq(usagePeriods.mode, principal.mode),
    resellerVisible(licenses.resellerId, principal),
    ids ? inArray(usagePeriods.productId, [...ids]) : undefined,
    productId === undefined ? undefined : eq(usagePeriods.productId, productId),
  );
}

export function chargeOf(
  period: Pick<typeof usagePeriods.$inferSelect, "unitAmount" | "discountPercent" | "months" | "overageUnits">,
): number | null {
  const price = periodUnitPrice(period);
  return price === null ? null : overageAmount(period.overageUnits, price);
}

export const PERIOD_METER = and(
  eq(usageMeters.vendorId, usagePeriods.vendorId),
  eq(usageMeters.id, usagePeriods.meterId),
);

export const PERIOD_LICENSE = and(
  eq(licenses.vendorId, usagePeriods.vendorId),
  eq(licenses.id, usagePeriods.licenseId),
);

export const LICENSE_CUSTOMER = and(
  eq(customers.vendorId, licenses.vendorId),
  eq(customers.mode, licenses.mode),
  eq(customers.id, licenses.customerId),
);

export function joinedPeriods(db: Db) {
  return db
    .select({
      period: usagePeriods,
      meterKey: usageMeters.key,
      customerId: licenses.customerId,
      customerName: customers.name,
    })
    .from(usagePeriods)
    .innerJoin(usageMeters, PERIOD_METER)
    .innerJoin(licenses, PERIOD_LICENSE)
    .innerJoin(customers, LICENSE_CUSTOMER);
}

export async function currenciesOf(db: Db, principal: Pick<Principal, "vendorId" | "mode">) {
  const rows = await db
    .select({ productId: storeSettings.productId, currency: storeSettings.currency })
    .from(storeSettings)
    .where(and(eq(storeSettings.vendorId, principal.vendorId), eq(storeSettings.mode, principal.mode)));
  return new Map(rows.map((row) => [row.productId, row.currency]));
}

function csvCell(value: string | number | boolean | null): string {
  if (value === null) {
    return "";
  }
  const text = typeof value === "string" && FORMULA_START.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const csvLine = (row: ExportRow) => `${EXPORT_COLUMNS.map((column) => csvCell(row[column])).join(",")}\r\n`;

export const csvHeader = () => `${EXPORT_COLUMNS.join(",")}\r\n`;

export interface ExportRequest {
  productId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  format: ExportFormat;
}

export async function usageExport(deps: Deps, principal: Principal, request: ExportRequest) {
  if (request.productId !== undefined) {
    await ownedProduct(deps.db, principal, request.productId);
  }
  const { "usage.exportBatchSize": batchSize } = await readSettings(deps.db, ["usage.exportBatchSize"]);
  const currencies = await currenciesOf(deps.db, principal);
  const where = (after: string): SQL | undefined =>
    and(
      scopeOf(principal, request.productId),
      request.from === undefined ? undefined : gt(usagePeriods.endsAt, request.from),
      request.to === undefined ? undefined : lt(usagePeriods.startsAt, request.to),
      gt(usagePeriods.id, after),
    );
  const fetchBatch = async (after: string) => {
    const rows = await joinedPeriods(deps.db).where(where(after)).orderBy(asc(usagePeriods.id)).limit(batchSize);
    return rows.map(({ period, meterKey, customerId }) => ({
      id: period.id,
      row: {
        licenseId: period.licenseId,
        customerId,
        productId: period.productId,
        meterId: period.meterId,
        meterKey,
        periodId: period.id,
        startsAt: period.startsAt.toISOString(),
        endsAt: period.endsAt.toISOString(),
        status: period.status,
        estimated: period.estimated,
        observedMax: period.observedMax,
        overrideValue: period.overrideValue,
        included: period.included,
        prepaidQuantity: period.prepaidQuantity,
        overageUnits: period.overageUnits,
        unitAmount: period.unitAmount,
        currency: currencies.get(period.productId) ?? "usd",
        charge: chargeOf(period),
      } satisfies ExportRow,
    }));
  };
  const encoder = new TextEncoder();
  const line = (row: ExportRow) => (request.format === "csv" ? csvLine(row) : `${JSON.stringify(row)}\n`);
  let pending = await fetchBatch("");
  let isHeaderSent = request.format !== "csv";
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!isHeaderSent) {
        isHeaderSent = true;
        controller.enqueue(encoder.encode(csvHeader()));
        return;
      }
      if (pending.length === 0) {
        controller.close();
        return;
      }
      const batch = pending;
      controller.enqueue(encoder.encode(batch.map((item) => line(item.row)).join("")));
      const last = batch.at(-1);
      pending = batch.length < batchSize || !last ? [] : await fetchBatch(last.id);
    },
  });
}
