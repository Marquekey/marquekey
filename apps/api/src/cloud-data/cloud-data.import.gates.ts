import { type SQL, sql } from "drizzle-orm";
import { capabilityLimit, capabilityStatus } from "../capabilities/capabilities.service.ts";
import { isPlanEnforced } from "../cloud-plans/cloud-plans.limits.ts";
import { floatingLicensesUsed } from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { vendorSetting } from "../infra/settings.ts";
import type { ImportBlocker, ImportReport } from "./cloud-data.import.report.ts";
import { GATED_TABLES } from "./cloud-data.tables.ts";

type Row = Readonly<Record<string, unknown>>;

export interface GateUnits {
  inUse: Map<string, number>;
  vendorBrands: number;
  floatingPlans: Set<string>;
  floatingLicenses: number;
  environmentsPerProduct: Map<string, number>;
  environmentModes: Set<string>;
  environmentProductModes: Set<string>;
}

export function emptyGateUnits(): GateUnits {
  return {
    inUse: new Map(),
    vendorBrands: 0,
    floatingPlans: new Set(),
    floatingLicenses: 0,
    environmentsPerProduct: new Map(),
    environmentModes: new Set(),
    environmentProductModes: new Set(),
  };
}

function increment(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function isUnfinishedLicense(row: Row, at: Date) {
  const endsAt = row.contract_ends_at;
  return row.status !== "revoked" && (endsAt == null || new Date(String(endsAt)) > at);
}

export function countGateUnits(units: GateUnits, table: string, row: Row, at: Date) {
  const inUse = GATED_TABLES[table]?.inUse;
  if (inUse?.isRow(row)) {
    increment(units.inUse, table);
  }
  const modeKey = `${String(row.product_id)}:${String(row.mode)}`;
  if (table === "brands" && row.reseller_id == null) {
    units.vendorBrands += 1;
  } else if (table === "plans" && row.licensing_model === "floating") {
    units.floatingPlans.add(String(row.id));
  } else if (table === "licenses" && units.floatingPlans.has(String(row.plan_id)) && isUnfinishedLicense(row, at)) {
    units.floatingLicenses += 1;
  } else if (table === "product_modes" && String(row.mode).startsWith("e_")) {
    units.environmentProductModes.add(modeKey);
  } else if (table === "environments") {
    units.environmentModes.add(modeKey);
    if (row.archived_at == null) {
      increment(units.environmentsPerProduct, String(row.product_id));
    }
  }
}

async function rowsInUse(db: Deps["db"], table: string, vendorId: string, where: SQL | undefined) {
  const filter = where ? sql` and ${where}` : sql``;
  const [row] = await db.execute<{ total: number }>(
    sql`select count(*)::int as total from ${sql.identifier(table)} where vendor_id = ${vendorId}${filter}`,
  );
  return row?.total ?? 0;
}

async function vendorBrandsOf(db: Deps["db"], vendorId: string) {
  const [row] = await db.execute<{ total: number }>(
    sql`select count(*)::int as total from brands where vendor_id = ${vendorId} and reseller_id is null`,
  );
  return row?.total ?? 0;
}

async function tableBlockers(deps: Deps, vendorId: string, report: ImportReport, units: GateUnits) {
  const blockers: ImportBlocker[] = [];
  for (const [table, gate] of Object.entries(GATED_TABLES)) {
    if ((report.tables[table]?.rows ?? 0) === 0) {
      continue;
    }
    if ((await capabilityStatus(deps, gate.capability, vendorId)) === "locked") {
      blockers.push({ code: "capability_locked", table, detail: gate.capability });
      continue;
    }
    const limit = gate.limitKey ? await capabilityLimit(deps, gate.limitKey, vendorId) : null;
    const adding = units.inUse.get(table) ?? 0;
    if (limit !== null && (await rowsInUse(deps.db, table, vendorId, gate.inUse?.where)) + adding > limit) {
      blockers.push({ code: "limit_reached", table, detail: gate.limitKey, rows: limit });
    }
  }
  return blockers;
}

async function brandBlockers(deps: Deps, vendorId: string, units: GateUnits): Promise<ImportBlocker[]> {
  if (units.vendorBrands === 0) {
    return [];
  }
  const extra = (await vendorBrandsOf(deps.db, vendorId)) + units.vendorBrands - 1;
  if (extra <= 0) {
    return [];
  }
  if ((await capabilityStatus(deps, "brands.multiple", vendorId)) === "locked") {
    return [{ code: "capability_locked", table: "brands", detail: "brands.multiple" }];
  }
  const limit = await capabilityLimit(deps, "brands", vendorId);
  return limit !== null && extra > limit
    ? [{ code: "limit_reached", table: "brands", detail: "brands", rows: limit }]
    : [];
}

async function floatingBlockers(deps: Deps, vendorId: string, units: GateUnits): Promise<ImportBlocker[]> {
  if (units.floatingPlans.size === 0) {
    return [];
  }
  if ((await capabilityStatus(deps, "licenses.floating", vendorId)) === "locked") {
    return [{ code: "capability_locked", table: "plans", detail: "licenses.floating" }];
  }
  const limit = await capabilityLimit(deps, "floating.licenses", vendorId);
  if (limit === null || units.floatingLicenses === 0) {
    return [];
  }
  const used = await floatingLicensesUsed(deps.db, vendorId, deps.now());
  return used + units.floatingLicenses > limit
    ? [{ code: "limit_reached", table: "licenses", detail: "floating.licenses", rows: limit }]
    : [];
}

async function environmentBlockers(deps: Deps, vendorId: string, units: GateUnits): Promise<ImportBlocker[]> {
  const blockers: ImportBlocker[] = [];
  if ([...units.environmentProductModes].some((mode) => !units.environmentModes.has(mode))) {
    blockers.push({ code: "row_invalid", table: "product_modes", detail: "environment_missing" });
  }
  if (units.environmentsPerProduct.size === 0) {
    return blockers;
  }
  const maxPerProduct = await vendorSetting(deps.db, vendorId, "environments.maxPerProduct");
  const existing = await deps.db.execute<{ productId: string; total: number }>(
    sql`select product_id as "productId", count(*)::int as total from environments
      where vendor_id = ${vendorId} and archived_at is null group by product_id`,
  );
  const onProduct = new Map(existing.map((row) => [row.productId, row.total]));
  for (const [productId, adding] of units.environmentsPerProduct) {
    if ((onProduct.get(productId) ?? 0) + adding > maxPerProduct) {
      blockers.push({
        code: "limit_reached",
        table: "environments",
        detail: "environments.maxPerProduct",
        rows: maxPerProduct,
      });
      break;
    }
  }
  return blockers;
}

export async function gateBlockers(
  deps: Deps,
  vendorId: string,
  report: ImportReport,
  units: GateUnits,
): Promise<ImportBlocker[]> {
  const environments = await environmentBlockers(deps, vendorId, units);
  if (!(await isPlanEnforced(deps.db))) {
    return environments;
  }
  return [
    ...(await tableBlockers(deps, vendorId, report, units)),
    ...(await brandBlockers(deps, vendorId, units)),
    ...(await floatingBlockers(deps, vendorId, units)),
    ...environments,
  ];
}

export async function lockGatedUnits(tx: Tx, vendorId: string) {
  for (const key of [
    `brand:${vendorId}:`,
    `environments:${vendorId}`,
    `floating.licenses:${vendorId}`,
    `resellers:${vendorId}`,
  ]) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
  }
}
