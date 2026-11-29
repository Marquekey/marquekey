import type { Db, Tx } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { artifactDownloads } from "@marquekey/db/artifacts";
import { licenseDocuments, licenseKeys, licenses } from "@marquekey/db/licenses";
import { orders } from "@marquekey/db/orders";
import { simulatorRuns } from "@marquekey/db/simulator";
import { stripeCancellations, subscriptions } from "@marquekey/db/subscriptions";
import { trials } from "@marquekey/db/trials";
import { usagePeriods } from "@marquekey/db/usage";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { assertProductWritable } from "../infra/products.ts";
import { type Reach, resellerReach } from "../infra/scope.ts";
import type { LicenseRow } from "./licenses.documents.ts";
import type { Overrides } from "./licenses.terms.ts";

export type LicenseScope = Pick<
  Principal,
  "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds" | "archivedProductIds"
>;

const LICENSE_NOT_FOUND = defineMessage("license not found");

export function licenseEventBase(
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id" | "customerId" | "resellerId">,
  at: Date,
) {
  return {
    vendorId: license.vendorId,
    productId: license.productId,
    mode: license.mode,
    at,
    licenseId: license.id,
    customerId: license.customerId,
    resellerId: license.resellerId,
  };
}

export function assertNotRevoked(license: Pick<LicenseRow, "status">) {
  if (license.status === "revoked") {
    throw new AppError("invalid_transition", defineMessage("a revoked license cannot change"));
  }
}

export function licenseView(row: LicenseRow, keyPrefix: string | null, overrides: Overrides) {
  return {
    id: row.id,
    productId: row.productId,
    customerId: row.customerId,
    resellerId: row.resellerId,
    planId: row.planId,
    status: row.status,
    suspensionReason: row.suspensionReason,
    term: row.term,
    contractEndsAt: row.contractEndsAt?.toISOString() ?? null,
    paidThroughAt: row.paidThroughAt?.toISOString() ?? null,
    scheduledMaxActivations: row.scheduledMaxActivations,
    revision: row.revision,
    overLimit: row.overLimit,
    overLimitSince: row.overLimitSince?.toISOString() ?? null,
    metadata: row.metadata,
    keyPrefix,
    overrides,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function visibleLicenses(principal: LicenseScope, reach: Reach = "write"): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(licenses.vendorId, principal.vendorId),
    eq(licenses.mode, principal.mode),
    resellerReach(licenses.resellerId, principal, reach),
    ids ? inArray(licenses.productId, [...ids]) : undefined,
  );
}

export async function ownedLicense(
  db: Db | Tx,
  principal: LicenseScope,
  id: string,
  lock?: "update",
  reach: Reach = "write",
): Promise<LicenseRow> {
  const query = db
    .select()
    .from(licenses)
    .where(and(visibleLicenses(principal, reach), eq(licenses.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", LICENSE_NOT_FOUND);
  }
  assertProductWritable(principal, row.productId);
  return row;
}

export async function currentPrefixes(db: Db | Tx, licenseIds: string[]) {
  if (licenseIds.length === 0) {
    return new Map<string, string>();
  }
  const rows = await db
    .select({ licenseId: licenseKeys.licenseId, prefix: licenseKeys.keyPrefix })
    .from(licenseKeys)
    .where(and(inArray(licenseKeys.licenseId, licenseIds), eq(licenseKeys.status, "current")));
  return new Map(rows.map((row) => [row.licenseId, row.prefix]));
}

export async function currentIssuerKid(
  db: Db | Tx,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">,
): Promise<string | null> {
  const [row] = await db
    .select({ kid: licenseDocuments.kid })
    .from(licenseDocuments)
    .where(
      and(
        eq(licenseDocuments.vendorId, license.vendorId),
        eq(licenseDocuments.productId, license.productId),
        eq(licenseDocuments.mode, license.mode),
        eq(licenseDocuments.licenseId, license.id),
      ),
    )
    .orderBy(desc(licenseDocuments.iat), desc(licenseDocuments.jti))
    .limit(1);
  return row?.kid ?? null;
}

export const LICENSE_DELETE_BLOCKERS = {
  activations: [activations, licenseDocuments],
  orders: [orders],
  subscriptions: [subscriptions, stripeCancellations],
  trials: [trials],
  usage: [usagePeriods],
  downloads: [artifactDownloads],
  simulator_runs: [simulatorRuns],
} as const;

export type LicenseDeleteBlocker = keyof typeof LICENSE_DELETE_BLOCKERS;

export const LICENSE_DELETE_BLOCKER_KINDS = Object.keys(LICENSE_DELETE_BLOCKERS) as [
  LicenseDeleteBlocker,
  ...LicenseDeleteBlocker[],
];

export async function licenseDeleteBlockers(
  db: Db | Tx,
  license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">,
): Promise<LicenseDeleteBlocker[]> {
  const checks = Object.entries(LICENSE_DELETE_BLOCKERS).flatMap(([kind, tables]) =>
    tables.map(
      (table) =>
        sql`select ${kind}::text as kind where exists (select 1 from ${table} where vendor_id = ${license.vendorId} and product_id = ${license.productId} and mode = ${license.mode} and license_id = ${license.id})`,
    ),
  );
  const rows = await db.execute<{ kind: string }>(sql.join(checks, sql` union all `));
  const found = new Set(rows.map((row) => row.kind));
  return LICENSE_DELETE_BLOCKER_KINDS.filter((kind) => found.has(kind));
}
