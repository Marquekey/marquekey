import type { Tx } from "@marquekey/db";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenseOverrides, licenses, type OverLimit } from "@marquekey/db/licenses";
import { ANY_FEATURE } from "@marquekey/format/schemas";
import { UNLIMITED_ACTIVATIONS } from "@marquekey/root-signing";
import { and, eq, inArray } from "drizzle-orm";
import { type Deps, scopeOf } from "../infra/context.ts";
import { addonLimitsOf } from "../license-commercial/license-commercial.service.ts";
import { planWithEntitlements } from "../plans/plans.service.ts";
import { productForDocument } from "../products/products.service.ts";
import type { CertificateCeiling } from "../trust/trust.service.ts";
import { currentSignerTerms, lastKnownCeiling } from "../trust/trust.sign.ts";
import {
  documentTerms,
  type KnownTerms,
  knownTermsFor,
  type LicenseRow,
  signedLimits,
  termsMissing,
} from "./licenses.documents.ts";

export const OPEN_CEILING = {
  cap: [],
  features: [ANY_FEATURE],
  limits: {},
  mdl: Number.MAX_SAFE_INTEGER,
  mac: UNLIMITED_ACTIVATIONS,
  grace: 0,
};

async function ceilingOf(tx: Tx, license: LicenseRow): Promise<CertificateCeiling> {
  const signer = await currentSignerTerms(tx, scopeOf(license), license.resellerId);
  if (signer) {
    return signer.ceiling;
  }
  return (await lastKnownCeiling(tx, scopeOf(license), license.resellerId)) ?? OPEN_CEILING;
}

export async function documentLimits(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  known?: KnownTerms,
): Promise<Record<string, number>> {
  const ceiling = await ceilingOf(tx, license);
  const terms = knownTermsFor(known, license, { ceiling }) ?? (await documentTerms(deps, tx, license, ceiling));
  return { ...terms.claims.limits };
}

const scopeKey = (...parts: string[]) => parts.join("\u0000");

function cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  const found = cache.get(key);
  if (found) {
    return found;
  }
  const loading = load();
  cache.set(key, loading);
  return loading;
}

export async function documentLimitsOf(
  tx: Tx,
  vendorId: string,
  rows: readonly LicenseRow[],
): Promise<Map<string, Record<string, number>>> {
  const limits = new Map<string, Record<string, number>>();
  if (rows.length === 0) {
    return limits;
  }
  const ids = rows.map((row) => row.id);
  const overrides = await tx
    .select()
    .from(licenseOverrides)
    .where(and(eq(licenseOverrides.vendorId, vendorId), inArray(licenseOverrides.licenseId, ids)));
  const commercial = await tx
    .select()
    .from(licenseCommercial)
    .where(and(eq(licenseCommercial.vendorId, vendorId), inArray(licenseCommercial.licenseId, ids)));
  const overrideOf = new Map(overrides.map((row) => [scopeKey(row.productId, row.mode, row.licenseId), row]));
  const commercialOf = new Map(commercial.map((row) => [scopeKey(row.productId, row.mode, row.licenseId), row]));
  const ceilings = new Map<string, Promise<CertificateCeiling>>();
  const products = new Map<string, Promise<unknown>>();
  const plans = new Map<string, Promise<Awaited<ReturnType<typeof planWithEntitlements>>>>();
  for (const license of rows) {
    const scope = { vendorId, productId: license.productId, mode: license.mode };
    const key = scopeKey(license.productId, license.mode, license.id);
    const product = await cached(products, license.productId, () =>
      productForDocument(tx, vendorId, license.productId),
    );
    const terms = await cached(plans, scopeKey(license.productId, license.mode, license.planId), () =>
      planWithEntitlements(tx, scope, license.planId),
    );
    const owned = commercialOf.get(key);
    if (license.vendorId !== vendorId || !product || !terms || !owned) {
      throw termsMissing();
    }
    const ceiling = await cached(ceilings, scopeKey(license.productId, license.mode, license.resellerId ?? ""), () =>
      ceilingOf(tx, license),
    );
    const signed = signedLimits({
      plan: Object.fromEntries(
        terms.entitlements.filter((row) => row.kind === "limit").map((row) => [row.key, Number(row.value)]),
      ),
      overrides: overrideOf.get(key)?.limits ?? {},
      addons: addonLimitsOf(owned),
      ceiling: ceiling.limits,
    });
    limits.set(license.id, { ...signed.limits });
  }
  return limits;
}

function shapeOf(over: OverLimit | null): string {
  return JSON.stringify((over ?? []).map(({ limit, max }) => [limit, max]));
}

function sameOverLimit(previous: OverLimit | null, over: OverLimit): boolean {
  return shapeOf(previous) === shapeOf(over);
}

export async function setOverLimit(tx: Tx, license: LicenseRow, over: OverLimit, at: Date): Promise<boolean> {
  if (sameOverLimit(license.overLimit, over)) {
    return false;
  }
  await tx
    .update(licenses)
    .set({
      overLimit: over.length > 0 ? over : null,
      overLimitSince: over.length > 0 ? (license.overLimitSince ?? at) : null,
    })
    .where(and(eq(licenses.vendorId, license.vendorId), eq(licenses.id, license.id)));
  return true;
}
