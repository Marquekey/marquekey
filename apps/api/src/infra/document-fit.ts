import { licenseOverrides, licenses } from "@marquekey/db/licenses";
import { planEntitlements, plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { FORMAT_LIMITS, metaSchema } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { activeCatalog, sellableCodes } from "../catalog/catalog.terms.ts";
import { kmsMessageLimitOfMode } from "../enterprise/kms/kms.signer.ts";
import { activeCeilings } from "../plans/plans.terms.ts";
import type { Tx } from "./context.ts";
import { AppError } from "./errors.ts";
import { readSettings } from "./settings.ts";

export type OverflowReason = "features" | "limits" | "meta" | "kms";

const SIGNED_PREFIX = "mldsa65-ed25519\njws:v1\n";
const LEAF_HEADER_MAX_BYTES = 160;
const LEAF_FIXED_CLAIMS_MAX_BYTES = 3_584;
const LIMIT_VALUE_MAX_BYTES = String(Number.MAX_SAFE_INTEGER).length;

export interface DocumentShape {
  planFeatures: readonly string[];
  wildcard: boolean;
  sellable: readonly string[];
  planLimits: readonly string[];
  ceilingLimits: readonly string[];
  planMeta: Record<string, unknown> | null;
  featuresAdd?: readonly string[];
  featuresRemove?: readonly string[];
  overrideLimits?: readonly string[];
  licenseMeta?: Record<string, unknown> | null;
}

const utf8Length = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function leafSigningInputBytes(terms: {
  features: ReadonlySet<string>;
  limits: ReadonlySet<string>;
  meta: Record<string, unknown>;
}): number {
  let claims = LEAF_FIXED_CLAIMS_MAX_BYTES + utf8Length(terms.meta);
  for (const feature of terms.features) {
    claims += utf8Length(feature) + 1;
  }
  for (const limit of terms.limits) {
    claims += utf8Length(limit) + LIMIT_VALUE_MAX_BYTES + 2;
  }
  return Buffer.byteLength(SIGNED_PREFIX) + LEAF_HEADER_MAX_BYTES + 1 + Math.ceil((claims * 4) / 3);
}

export function documentOverflow(shape: DocumentShape, kmsLimit: number | null = null): OverflowReason | null {
  const removed = new Set(shape.featuresRemove ?? []);
  const features = new Set(
    [...shape.planFeatures, ...(shape.wildcard ? shape.sellable : []), ...(shape.featuresAdd ?? [])].filter(
      (key) => !removed.has(key),
    ),
  );
  if (features.size > FORMAT_LIMITS.features) {
    return "features";
  }
  const limits = new Set([...shape.planLimits, ...(shape.overrideLimits ?? []), ...shape.ceilingLimits]);
  if (limits.size > FORMAT_LIMITS.limits) {
    return "limits";
  }
  const meta = { ...(shape.planMeta ?? {}), ...(shape.licenseMeta ?? {}) };
  if (Object.keys(meta).length > 0 && !metaSchema.safeParse(meta).success) {
    return "meta";
  }
  return kmsLimit !== null && leafSigningInputBytes({ features, limits, meta }) > kmsLimit ? "kms" : null;
}

export function documentTooLarge(reason: OverflowReason, licenseIds: readonly string[]) {
  const error = new AppError(
    "document_too_large",
    reason === "kms"
      ? defineMessage("the signed document of a license would be larger than the key management service signs")
      : defineMessage("the signed document of a license would not fit the format ({reason})"),
    { reason },
    { reason, licenseIds: [...licenseIds] },
  );
  return reason === "kms"
    ? error.withNextStep(defineMessage("Reduce the document or move the key out of the key management service"))
    : error;
}

type Scope = { vendorId: string; productId: string; mode: string };

export async function ceilingLimitKeys(tx: Tx, scope: Scope): Promise<string[]> {
  return [...new Set((await activeCeilings(tx, scope)).flatMap((ceiling) => Object.keys(ceiling.limits)))];
}

export async function assertLicenseDocumentFits(
  tx: Tx,
  scope: Scope,
  shape: Omit<DocumentShape, "sellable" | "ceilingLimits">,
) {
  const reason = documentOverflow(
    {
      ...shape,
      sellable: shape.wildcard ? sellableCodes(await activeCatalog(tx, scope)) : [],
      ceilingLimits: await ceilingLimitKeys(tx, scope),
    },
    await kmsMessageLimitOfMode(tx, scope),
  );
  if (reason) {
    throw documentTooLarge(reason, []);
  }
}

async function plansToCheck(tx: Tx, target: { vendorId: string; productId: string; planId?: string }) {
  const planIds =
    target.planId === undefined
      ? (
          await tx
            .select({ planId: planEntitlements.planId })
            .from(planEntitlements)
            .where(
              and(
                eq(planEntitlements.vendorId, target.vendorId),
                eq(planEntitlements.productId, target.productId),
                eq(planEntitlements.kind, "wildcard"),
              ),
            )
        ).map((row) => row.planId)
      : [target.planId];
  if (planIds.length === 0) {
    return [];
  }
  const rows = await tx
    .select()
    .from(plans)
    .where(and(eq(plans.vendorId, target.vendorId), eq(plans.productId, target.productId), inArray(plans.id, planIds)));
  const entitlements = await tx
    .select()
    .from(planEntitlements)
    .where(and(eq(planEntitlements.vendorId, target.vendorId), inArray(planEntitlements.planId, planIds)));
  return rows.map((plan) => {
    const own = entitlements.filter((row) => row.planId === plan.id);
    return {
      plan,
      features: own.filter((row) => row.kind === "feature").map((row) => row.key),
      wildcard: own.some((row) => row.kind === "wildcard"),
      limits: own.filter((row) => row.kind === "limit").map((row) => row.key),
    };
  });
}

async function servedLicensesOf(tx: Tx, plan: Scope & { id: string }, onlyCustomized: boolean, limit?: number) {
  const query = tx
    .select({
      id: licenses.id,
      metadata: licenses.metadata,
      featuresAdd: licenseOverrides.featuresAdd,
      featuresRemove: licenseOverrides.featuresRemove,
      limits: licenseOverrides.limits,
    })
    .from(licenses)
    .leftJoin(
      licenseOverrides,
      and(eq(licenseOverrides.vendorId, licenses.vendorId), eq(licenseOverrides.licenseId, licenses.id)),
    )
    .where(
      and(
        eq(licenses.vendorId, plan.vendorId),
        eq(licenses.productId, plan.productId),
        eq(licenses.mode, plan.mode),
        eq(licenses.planId, plan.id),
        ne(licenses.status, "revoked"),
        onlyCustomized ? or(isNotNull(licenses.metadata), isNotNull(licenseOverrides.licenseId)) : undefined,
      ),
    )
    .orderBy(licenses.id);
  return limit === undefined ? query : query.limit(limit);
}

export async function assertDocumentsFit(tx: Tx, target: { vendorId: string; productId: string; planId?: string }) {
  await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.vendorId, target.vendorId), eq(products.id, target.productId)))
    .for("share");
  const checked = await plansToCheck(tx, target);
  if (checked.length === 0) {
    return;
  }
  const sellable = sellableCodes(await activeCatalog(tx, target));
  const listSize = (await readSettings(tx, ["catalog.inUseListSize"]))["catalog.inUseListSize"];
  const ceilingsByMode = new Map<string, string[]>();
  const kmsLimitsByMode = new Map<string, number | null>();
  const affected: string[] = [];
  let firstReason: OverflowReason | null = null;
  for (const { plan, ...terms } of checked) {
    const scope = { vendorId: plan.vendorId, productId: plan.productId, mode: plan.mode };
    const ceilingLimits = ceilingsByMode.get(plan.mode) ?? (await ceilingLimitKeys(tx, scope));
    ceilingsByMode.set(plan.mode, ceilingLimits);
    const kmsLimit = kmsLimitsByMode.has(plan.mode)
      ? (kmsLimitsByMode.get(plan.mode) ?? null)
      : await kmsMessageLimitOfMode(tx, scope);
    kmsLimitsByMode.set(plan.mode, kmsLimit);
    const base = {
      planFeatures: terms.features,
      wildcard: terms.wildcard,
      sellable,
      planLimits: terms.limits,
      ceilingLimits,
      planMeta: plan.metadata,
    };
    const baseReason = documentOverflow(base, kmsLimit);
    if (baseReason) {
      firstReason ??= baseReason;
      const rows = await servedLicensesOf(tx, { ...scope, id: plan.id }, false, listSize);
      affected.push(...rows.map((row) => row.id));
      continue;
    }
    for (const row of await servedLicensesOf(tx, { ...scope, id: plan.id }, true)) {
      const reason = documentOverflow(
        {
          ...base,
          featuresAdd: row.featuresAdd ?? [],
          featuresRemove: row.featuresRemove ?? [],
          overrideLimits: Object.keys(row.limits ?? {}),
          licenseMeta: row.metadata,
        },
        kmsLimit,
      );
      if (reason) {
        firstReason ??= reason;
        affected.push(row.id);
      }
    }
  }
  if (firstReason) {
    throw documentTooLarge(firstReason, affected.slice(0, listSize));
  }
}
