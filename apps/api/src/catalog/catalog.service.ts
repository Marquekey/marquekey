import type { Db } from "@marquekey/db";
import { type productFeatures, productLimits, type productMetadataSchemas } from "@marquekey/db/catalog";
import { licenseOverrides, licenses } from "@marquekey/db/licenses";
import { planEntitlements, plans } from "@marquekey/db/plans";
import { productModes } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { actorOf, type Principal, type Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { suggestionsOf } from "./catalog.metadata-schema.ts";

export type FeatureRow = typeof productFeatures.$inferSelect;

export type LimitRow = typeof productLimits.$inferSelect;

export type SchemaRow = typeof productMetadataSchemas.$inferSelect;

export type Labels = Partial<Record<string, string>>;

export function cleanLabels(labels: Labels | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(labels ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

export const FEATURE_NOT_FOUND = defineMessage("feature not found");

export const LIMIT_NOT_FOUND = defineMessage("limit not found");

export function featureView(row: FeatureRow) {
  return {
    id: row.id,
    code: row.key,
    labels: row.labels,
    sellable: row.sellable,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

export function limitView(row: LimitRow) {
  return {
    id: row.id,
    code: row.key,
    featureCode: row.featureKey,
    unit: row.unit,
    labels: row.labels,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

export function schemaView(row: SchemaRow) {
  return {
    id: row.id,
    version: row.version,
    schema: row.schema,
    suggestions: suggestionsOf(row.schema),
    createdAt: row.createdAt.toISOString(),
  };
}

export async function assertCatalogEditable(db: Db | Tx, vendorId: string, productId: string) {
  const [imported] = await db
    .select({ mode: productModes.mode })
    .from(productModes)
    .where(
      and(
        eq(productModes.vendorId, vendorId),
        eq(productModes.productId, productId),
        isNotNull(productModes.packageGeneratedAt),
      ),
    )
    .limit(1);
  if (imported) {
    throw new AppError(
      "catalog_read_only",
      defineMessage("the vendor keeps the catalog of this product; import a new package to update it"),
    );
  }
}

export async function recordCatalogChange(
  tx: Tx,
  principal: Principal,
  productId: string,
  at: Date,
  data: Record<string, unknown>,
) {
  await recordEvent(tx, actorOf(principal), {
    action: "catalog.updated",
    vendorId: principal.vendorId,
    at,
    data: { productId, ...data },
  });
}

export interface CatalogUsage {
  plans: { id: string; slug: string; mode: string }[];
  licenses: { id: string; mode: string }[];
  limits: { id: string; code: string }[];
}

async function catalogUsage(
  db: Db | Tx,
  scope: { vendorId: string; productId: string },
  kind: "feature" | "limit",
  key: string,
): Promise<CatalogUsage> {
  const size = (await readSettings(db, ["catalog.inUseListSize"]))["catalog.inUseListSize"];
  const usedPlans = await db
    .selectDistinct({ id: plans.id, slug: plans.slug, mode: plans.mode })
    .from(planEntitlements)
    .innerJoin(
      plans,
      and(
        eq(plans.vendorId, planEntitlements.vendorId),
        eq(plans.productId, planEntitlements.productId),
        eq(plans.mode, planEntitlements.mode),
        eq(plans.id, planEntitlements.planId),
      ),
    )
    .where(
      and(
        eq(planEntitlements.vendorId, scope.vendorId),
        eq(planEntitlements.productId, scope.productId),
        eq(planEntitlements.kind, kind),
        eq(planEntitlements.key, key),
        isNull(plans.archivedAt),
      ),
    )
    .limit(size);
  const reference =
    kind === "feature" ? sql`${key} = any(${licenseOverrides.featuresAdd})` : sql`${licenseOverrides.limits} ? ${key}`;
  const usedLicenses = await db
    .select({ id: licenses.id, mode: licenses.mode })
    .from(licenseOverrides)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, licenseOverrides.vendorId),
        eq(licenses.productId, licenseOverrides.productId),
        eq(licenses.mode, licenseOverrides.mode),
        eq(licenses.id, licenseOverrides.licenseId),
      ),
    )
    .where(
      and(
        eq(licenseOverrides.vendorId, scope.vendorId),
        eq(licenseOverrides.productId, scope.productId),
        ne(licenses.status, "revoked"),
        reference,
      ),
    )
    .limit(size);
  const dependentLimits =
    kind === "feature"
      ? await db
          .select({ id: productLimits.id, code: productLimits.key })
          .from(productLimits)
          .where(
            and(
              eq(productLimits.vendorId, scope.vendorId),
              eq(productLimits.productId, scope.productId),
              eq(productLimits.featureKey, key),
              isNull(productLimits.archivedAt),
            ),
          )
          .limit(size)
      : [];
  return { plans: usedPlans, licenses: usedLicenses, limits: dependentLimits };
}

export async function assertNotInUse(
  db: Db | Tx,
  scope: { vendorId: string; productId: string },
  kind: "feature" | "limit",
  key: string,
) {
  const usage = await catalogUsage(db, scope, kind, key);
  if (usage.plans.length > 0 || usage.licenses.length > 0 || usage.limits.length > 0) {
    throw new AppError(
      "catalog_in_use",
      defineMessage("{key} is used by plans, licenses or limits"),
      { key },
      { ...usage },
    );
  }
}

export function exists(key: string) {
  return new AppError("catalog_exists", defineMessage("{key} already exists"), { key }, { setting: "code", key });
}

export function limitReached(what: "features" | "limits" | "schemas", limit: number) {
  return new AppError(
    "catalog_limit_reached",
    defineMessage("this product already has {limit} {what}"),
    { limit, what },
    { limit },
  );
}
