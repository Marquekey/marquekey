import { resellers } from "@marquekey/db/resellers";
import { and, eq, lt } from "drizzle-orm";
import { hasEvent, recordEvent } from "../../audit/audit.service.ts";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { type Deps, scopeOf } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { emitNotice } from "../../notifications/notifications.service.ts";
import type { Period } from "../../reports/reports.period.ts";
import { previousPeriod, signEmissionBundle } from "../../reports/reports.signed.ts";
import { ownedReseller, type ResellerRow, resellerScope } from "../resellers/resellers.service.ts";
import { hasValidReport, storeEmissionReport } from "./emission-reports.service.ts";

const SYSTEM = { type: "system" } as const;

function activeResellers(deps: Deps, period: Period) {
  return deps.db
    .select()
    .from(resellers)
    .where(and(eq(resellers.status, "active"), lt(resellers.createdAt, period.to)));
}

async function isPending(deps: Deps, reseller: ResellerRow, period: Period) {
  const status = await capabilityStatus(deps, "resellers.reports", reseller.vendorId);
  return status === "enabled" && !(await hasValidReport(deps.db, reseller, period.label));
}

async function generateFor(deps: Deps, reseller: ResellerRow, period: Period) {
  const view = {
    vendorId: reseller.vendorId,
    mode: scopeOf(reseller).mode,
    resellerId: reseller.id,
    apiKey: null,
    productIds: null,
  };
  const { bundle } = await signEmissionBundle(deps, view, {
    scope: scopeOf(reseller),
    sub: reseller.id,
    period: period.label,
  });
  await deps.db.transaction(async (tx) => {
    const locked = await ownedReseller(tx, view, reseller.id, "update");
    await storeEmissionReport(deps, tx, SYSTEM, { reseller: locked, bundle, source: "generated" });
  });
}

export async function generateEmissionReports(deps: Deps) {
  const period = previousPeriod(deps.now());
  const rows = await activeResellers(deps, period);
  for (const reseller of rows) {
    if (reseller.topology !== "tenant" || !(await isPending(deps, reseller, period))) {
      continue;
    }
    try {
      await generateFor(deps, reseller, period);
    } catch (error) {
      deps.log("emission.generate_failed", {
        vendorId: reseller.vendorId,
        productId: reseller.productId,
        mode: reseller.mode,
        resellerId: reseller.id,
        error: error instanceof AppError ? error.code : String(error),
      });
    }
  }
}

async function warnMissing(deps: Deps, reseller: ResellerRow, period: Period) {
  const data = { resellerId: reseller.id, period: period.label };
  const at = deps.now();
  await deps.db.transaction(async (tx) => {
    const isWarned = await hasEvent(tx, { vendorId: reseller.vendorId, action: "emission_report.missing", data });
    if (isWarned) {
      return;
    }
    await recordEvent(tx, SYSTEM, { action: "emission_report.missing", ...resellerScope(reseller), at, data });
    await emitNotice(tx, {
      type: "emission_report.missing",
      vendorId: reseller.vendorId,
      resellerId: null,
      subject: { type: "reseller", ref: reseller.id, name: reseller.name },
      data,
      dedupeKey: `emission:${reseller.id}:${period.label}`,
      at,
    });
  });
}

export async function warnMissingEmissionReports(deps: Deps) {
  const now = deps.now();
  const period = previousPeriod(now);
  const rows = await activeResellers(deps, period);
  for (const reseller of rows) {
    const settings = await readVendorSettings(deps.db, reseller.vendorId, ["resellers.reportDueDay"]);
    if (settings["resellers.reportDueDay"] === now.getUTCDate() && (await isPending(deps, reseller, period))) {
      await warnMissing(deps, reseller, period);
    }
  }
}
