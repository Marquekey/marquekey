import type { Db, Tx } from "@marquekey/db";
import { licenseOverrides } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray } from "drizzle-orm";
import { checkMetadata } from "../catalog/catalog.metadata.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import { assertLicenseDocumentFits } from "../infra/document-fit.ts";
import { AppError } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { withAddonLimits } from "../license-commercial/license-commercial.service.ts";
import { type PlanEntitlementRow, type PlanRow, planTermsOf } from "../plans/plans.service.ts";
import { assertCatalogTerms, assertWithinCeilings, enabledFeatures } from "../plans/plans.terms.ts";

type OverrideRow = typeof licenseOverrides.$inferSelect;

export interface Overrides {
  featuresAdd: string[];
  featuresRemove: string[];
  limits: Record<string, number>;
  maxActivations: number | null;
  documentSeconds: number | null;
  graceSeconds: number | null;
}

export const NO_OVERRIDES: Overrides = {
  featuresAdd: [],
  featuresRemove: [],
  limits: {},
  maxActivations: null,
  documentSeconds: null,
  graceSeconds: null,
};

export type OverridesPatch = { [K in keyof Overrides]?: Overrides[K] };

function overridesOf(row: OverrideRow | undefined): Overrides {
  return row
    ? {
        featuresAdd: [...row.featuresAdd].sort(),
        featuresRemove: [...row.featuresRemove].sort(),
        limits: row.limits,
        maxActivations: row.maxActivations,
        documentSeconds: row.documentSeconds,
        graceSeconds: row.graceSeconds,
      }
    : NO_OVERRIDES;
}

export function mergeOverrides(current: Overrides, patch: OverridesPatch | undefined): Overrides {
  return {
    featuresAdd: patch?.featuresAdd ? [...new Set(patch.featuresAdd)].sort() : current.featuresAdd,
    featuresRemove: patch?.featuresRemove ? [...new Set(patch.featuresRemove)].sort() : current.featuresRemove,
    limits: patch?.limits ?? current.limits,
    maxActivations: patch?.maxActivations === undefined ? current.maxActivations : patch.maxActivations,
    documentSeconds: patch?.documentSeconds === undefined ? current.documentSeconds : patch.documentSeconds,
    graceSeconds: patch?.graceSeconds === undefined ? current.graceSeconds : patch.graceSeconds,
  };
}

export function isEmptyOverrides(overrides: Overrides): boolean {
  return JSON.stringify(overrides) === JSON.stringify(NO_OVERRIDES);
}

export async function overridesFor(
  db: Db | Tx,
  license: { vendorId: string; productId: string; mode: string; id: string },
) {
  const [row] = await db
    .select()
    .from(licenseOverrides)
    .where(
      and(
        eq(licenseOverrides.vendorId, license.vendorId),
        eq(licenseOverrides.productId, license.productId),
        eq(licenseOverrides.mode, license.mode),
        eq(licenseOverrides.licenseId, license.id),
      ),
    );
  return overridesOf(row);
}

export async function overridesForMany(
  db: Db | Tx,
  licenses: readonly { vendorId: string; productId: string; mode: string; id: string }[],
) {
  const found = new Map<string, Overrides>();
  const vendorIds = [...new Set(licenses.map((license) => license.vendorId))];
  const rows =
    licenses.length === 0
      ? []
      : await db
          .select()
          .from(licenseOverrides)
          .where(
            and(
              inArray(licenseOverrides.vendorId, vendorIds),
              inArray(
                licenseOverrides.licenseId,
                licenses.map((license) => license.id),
              ),
            ),
          );
  const byLicense = new Map(rows.map((row) => [`${row.vendorId}/${row.productId}/${row.mode}/${row.licenseId}`, row]));
  for (const license of licenses) {
    found.set(
      license.id,
      overridesOf(byLicense.get(`${license.vendorId}/${license.productId}/${license.mode}/${license.id}`)),
    );
  }
  return found;
}

export function effectiveMaxActivations(plan: Pick<PlanRow, "maxActivations">, overrides: Overrides): number {
  return overrides.maxActivations ?? plan.maxActivations;
}

export async function effectiveTerms(
  db: Db | Tx,
  plan: PlanRow,
  entitlements: readonly PlanEntitlementRow[],
  overrides: Overrides,
  addonLimits: Readonly<Record<string, number>>,
) {
  const base = planTermsOf(entitlements);
  const catalog = await activeCatalog(db, plan);
  return {
    features: [
      ...enabledFeatures(catalog, {
        features: [...base.features, ...overrides.featuresAdd],
        wildcard: base.wildcard,
        removed: overrides.featuresRemove,
      }),
    ].sort(),
    limits: withAddonLimits({ ...base.limits, ...overrides.limits }, addonLimits),
    maxActivations: effectiveMaxActivations(plan, overrides),
    documentSeconds: overrides.documentSeconds ?? plan.documentSeconds,
    graceSeconds: overrides.graceSeconds ?? plan.graceSeconds,
  };
}

export async function checkLicenseTerms(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string },
  input: {
    plan: PlanRow;
    entitlements: readonly PlanEntitlementRow[];
    overrides: Overrides;
    addonLimits: Readonly<Record<string, number>>;
    metadata: Record<string, unknown> | null;
  },
) {
  const base = planTermsOf(input.entitlements);
  const ceiling = (await readSettings(tx, ["plans.maxActivationsCeiling"]))["plans.maxActivationsCeiling"];
  if (effectiveMaxActivations(input.plan, input.overrides) > ceiling) {
    throw new AppError(
      "invalid_request",
      defineMessage("maxActivations: a license allows at most {max} activations"),
      {
        max: ceiling,
      },
      { setting: "maxActivations" },
    );
  }
  const catalog = await activeCatalog(tx, scope);
  const explicit = [...base.features, ...input.overrides.featuresAdd];
  assertCatalogTerms(catalog, {
    features: explicit,
    wildcard: base.wildcard,
    removed: input.overrides.featuresRemove,
    limits: input.overrides.limits,
  });
  const removed = new Set(input.overrides.featuresRemove);
  await assertWithinCeilings(
    tx,
    { ...scope, resellerId: input.plan.resellerId },
    {
      features: explicit.filter((code) => !removed.has(code)),
      limits: withAddonLimits({ ...base.limits, ...input.overrides.limits }, input.addonLimits),
      maxActivations: effectiveMaxActivations(input.plan, input.overrides),
    },
  );
  await assertLicenseDocumentFits(tx, scope, {
    planFeatures: base.features,
    wildcard: base.wildcard,
    planLimits: Object.keys(base.limits),
    planMeta: input.plan.metadata,
    featuresAdd: input.overrides.featuresAdd,
    featuresRemove: input.overrides.featuresRemove,
    overrideLimits: Object.keys(input.overrides.limits),
    licenseMeta: input.metadata,
  });
  await checkMetadata(tx, scope, { ...(input.plan.metadata ?? {}), ...(input.metadata ?? {}) }, { partial: false });
}

export function assertAddonLimits(
  entitlements: readonly PlanEntitlementRow[],
  overrides: Overrides,
  addonLimits: Readonly<Record<string, number>>,
) {
  const limits = { ...planTermsOf(entitlements).limits, ...overrides.limits };
  const unboundedAddons = Object.keys(addonLimits).filter((key) => limits[key] === undefined);
  if (unboundedAddons.length > 0) {
    throw new AppError(
      "invalid_terms",
      defineMessage("an add-on adds units only to a finite limit of the license"),
      {},
      { unboundedAddons },
    );
  }
}
