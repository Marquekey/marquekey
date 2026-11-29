import type { Db, Tx } from "@marquekey/db";
import { ANY_FEATURE, FORMAT_LIMITS } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { type CatalogSnapshot, sellableCodes } from "../catalog/catalog.terms.ts";
import { scopeOf } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { scheduledCertificate } from "../trust/trust.certificates.ts";
import { certificateCeilingSchema } from "../trust/trust.service.ts";
import { type CeilingTerms, currentSignerTerms, resellerCeilings } from "../trust/trust.sign.ts";

export interface Terms {
  features: readonly string[];
  wildcard: boolean;
  removed?: readonly string[];
  limits: Readonly<Record<string, number>>;
  maxActivations: number;
}

export function enabledFeatures(catalog: CatalogSnapshot, terms: Pick<Terms, "features" | "wildcard" | "removed">) {
  const enabled = new Set(terms.features);
  if (terms.wildcard) {
    for (const code of sellableCodes(catalog)) {
      enabled.add(code);
    }
  }
  for (const code of terms.removed ?? []) {
    enabled.delete(code);
  }
  return enabled;
}

export function assertCatalogTerms(catalog: CatalogSnapshot, terms: Omit<Terms, "maxActivations">) {
  const unknownFeatures = [...terms.features, ...(terms.removed ?? [])].filter((code) => !catalog.features.has(code));
  const unknownLimits = Object.keys(terms.limits).filter((code) => !catalog.limits.has(code));
  const enabled = enabledFeatures(catalog, terms);
  const disabledLimits = Object.keys(terms.limits).filter((code) => {
    const featureCode = catalog.limits.get(code)?.featureCode ?? null;
    return featureCode !== null && !enabled.has(featureCode);
  });
  const tooMany =
    new Set(terms.features).size > FORMAT_LIMITS.features || Object.keys(terms.limits).length > FORMAT_LIMITS.limits;
  if (unknownFeatures.length + unknownLimits.length + disabledLimits.length > 0 || tooMany) {
    throw new AppError(
      "invalid_terms",
      defineMessage("the features or limits do not fit the catalog of the product"),
      {},
      { unknownFeatures, unknownLimits, disabledLimits },
    );
  }
}

export interface CeilingViolation {
  kind: "feature" | "limit" | "activations";
  key: string | null;
  value: number | null;
  max: number | null;
}

export interface CeilingScope {
  vendorId: string;
  productId: string;
  mode: string;
  resellerId?: string | null;
}

export async function activeCeilings(db: Db | Tx, scope: CeilingScope): Promise<CeilingTerms[]> {
  const trustScope = scopeOf(scope);
  if (scope.resellerId) {
    return resellerCeilings(db, trustScope, scope.resellerId);
  }
  const current = await currentSignerTerms(db, trustScope, null);
  if (!current) {
    return [];
  }
  const scheduled = await scheduledCertificate(db, trustScope, current.kid);
  return [current.ceiling, ...(scheduled ? [certificateCeilingSchema.parse(scheduled.ceiling)] : [])];
}

export function ceilingViolations(
  ceilings: readonly CeilingTerms[],
  terms: Pick<Terms, "features" | "limits" | "maxActivations">,
): CeilingViolation[] {
  const violations: CeilingViolation[] = [];
  const seen = new Set<string>();
  const add = (violation: CeilingViolation) => {
    const id = `${violation.kind}:${violation.key}`;
    if (!seen.has(id)) {
      seen.add(id);
      violations.push(violation);
    }
  };
  for (const ceiling of ceilings) {
    if (!ceiling.features.includes(ANY_FEATURE)) {
      for (const key of terms.features.filter((code) => !ceiling.features.includes(code))) {
        add({ kind: "feature", key, value: null, max: null });
      }
    }
    for (const [key, max] of Object.entries(ceiling.limits)) {
      const value = terms.limits[key];
      if (value !== undefined && value > max) {
        add({ kind: "limit", key, value, max });
      }
    }
    if (terms.maxActivations > ceiling.mac) {
      add({ kind: "activations", key: null, value: terms.maxActivations, max: ceiling.mac });
    }
  }
  return violations;
}

export async function assertWithinCeilings(
  db: Db | Tx,
  scope: CeilingScope,
  terms: Pick<Terms, "features" | "limits" | "maxActivations">,
) {
  const violations = ceilingViolations(await activeCeilings(db, scope), terms);
  if (violations.length > 0 && scope.resellerId) {
    throw new AppError(
      "reseller_ceiling_exceeded",
      defineMessage("the terms exceed the ceiling of the reseller"),
      {},
      { violations },
    );
  }
  if (violations.length > 0) {
    throw new AppError(
      "exceeds_issuer_certificate",
      defineMessage("the terms exceed the issuer certificate"),
      {},
      { violations },
    );
  }
}
