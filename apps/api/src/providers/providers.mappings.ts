import { type MappingAddons, providerMappings } from "@marquekey/db/providers";
import { supportLevels } from "@marquekey/db/store-pricing";
import type { Interval } from "@marquekey/db/store-settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, isUniqueViolation, notFound } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { withAddonLimits } from "../license-commercial/license-commercial.service.ts";
import { assertLicensePlan } from "../plans/plans.reseller.ts";
import { entitlementsOfPlan, ownedPlan, planTermsOf } from "../plans/plans.service.ts";
import { assertCatalogTerms, assertWithinCeilings, enabledFeatures } from "../plans/plans.terms.ts";
import { findProvider } from "./providers.service.ts";

type MappingRow = typeof providerMappings.$inferSelect;

export interface MappingValues {
  planId: string;
  instances: number;
  addons: MappingAddons;
  supportLevelKey: string | null;
  interval: Interval | null;
  perpetual: boolean;
  checkoutUrl: string | null;
  enabled: boolean;
}

export type MappingInput = Partial<MappingValues> & { productId: string; externalRef: string; planId: string };
export type MappingPatch = Partial<MappingValues>;

const MAPPINGS_ORDER: Keyset = { sort: providerMappings.createdAt, id: providerMappings.id, direction: "desc" };
const MAPPING_NOT_FOUND = defineMessage("mapping not found");

export function mappingView(row: MappingRow) {
  return {
    id: row.id,
    providerId: row.providerId,
    productId: row.productId,
    externalRef: row.externalRef,
    planId: row.planId,
    instances: row.instances,
    addons: row.addons,
    supportLevelKey: row.supportLevelKey,
    interval: row.interval,
    perpetual: row.perpetual,
    checkoutUrl: row.checkoutUrl,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function refInUse() {
  return new AppError(
    "mapping_ref_in_use",
    defineMessage("this product, variant or price of the provider already has a mapping"),
  );
}

async function assertStripeCheckoutOff(tx: Tx, scope: { vendorId: string; productId: string; mode: string }) {
  const [settings] = await tx
    .select({ checkoutEnabled: storeSettings.checkoutEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  if (settings?.checkoutEnabled) {
    throw new AppError("stripe_checkout_active", defineMessage("Stripe checkout sells this product in this mode"));
  }
}

async function assertValidMapping(
  tx: Tx,
  principal: Principal,
  scope: { vendorId: string; productId: string; mode: string },
  values: MappingValues,
) {
  const plan = await ownedPlan(tx, principal, values.planId);
  if (plan.productId !== scope.productId) {
    throw notFound("product");
  }
  if (plan.archivedAt !== null) {
    throw new AppError("invalid_request", defineMessage("planId: this plan is archived"), {}, { setting: "planId" });
  }
  assertLicensePlan(plan);
  if (values.perpetual && values.interval !== null) {
    throw new AppError(
      "invalid_request",
      defineMessage("interval: a perpetual mapping has no interval"),
      {},
      { setting: "interval" },
    );
  }
  if (values.supportLevelKey !== null) {
    const [level] = await tx
      .select({ id: supportLevels.id })
      .from(supportLevels)
      .where(
        and(
          eq(supportLevels.vendorId, scope.vendorId),
          eq(supportLevels.productId, scope.productId),
          eq(supportLevels.mode, scope.mode),
          eq(supportLevels.key, values.supportLevelKey),
          isNull(supportLevels.archivedAt),
        ),
      );
    if (!level) {
      throw new AppError(
        "invalid_request",
        defineMessage("supportLevelKey: this support level does not exist"),
        {},
        { setting: "supportLevelKey" },
      );
    }
  }
  const base = planTermsOf(await entitlementsOfPlan(tx, scope, plan.id));
  const addonLimits = values.addons.limit ?? {};
  const catalog = await activeCatalog(tx, scope);
  assertCatalogTerms(catalog, { features: base.features, wildcard: base.wildcard, limits: addonLimits });
  await assertWithinCeilings(tx, scope, {
    features: [...enabledFeatures(catalog, base)].sort(),
    limits: withAddonLimits(base.limits, addonLimits),
    maxActivations: values.instances,
  });
}

export async function listMappings(
  deps: Pick<Deps, "db">,
  principal: Principal,
  providerId: string,
  query: PageRequest & { productId?: string | undefined },
) {
  const provider = await findProvider(deps.db, principal, providerId, { includeDeleted: true });
  const productIds = principal.productIds;
  const window = await pageWindow(deps.db, query, "ppm_");
  const rows = await deps.db
    .select()
    .from(providerMappings)
    .where(
      and(
        eq(providerMappings.vendorId, provider.vendorId),
        eq(providerMappings.mode, provider.mode),
        eq(providerMappings.providerId, provider.id),
        query.productId ? eq(providerMappings.productId, query.productId) : undefined,
        productIds ? inArray(providerMappings.productId, [...productIds]) : undefined,
        afterPosition(window, MAPPINGS_ORDER),
      ),
    )
    .orderBy(...orderOf(MAPPINGS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => mappingView(row),
  );
}

export async function createMapping(deps: Deps, principal: Principal, providerId: string, input: MappingInput) {
  const now = deps.now();
  const values: MappingValues = {
    planId: input.planId,
    instances: input.instances ?? 1,
    addons: input.addons ?? {},
    supportLevelKey: input.supportLevelKey ?? null,
    interval: input.interval ?? null,
    perpetual: input.perpetual ?? false,
    checkoutUrl: input.checkoutUrl ?? null,
    enabled: input.enabled ?? true,
  };
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const provider = await findProvider(tx, principal, providerId, { lock: "update" });
      const product = await ownedProduct(tx, principal, input.productId);
      const scope = { vendorId: provider.vendorId, productId: product.id, mode: provider.mode };
      await assertValidMapping(tx, principal, scope, values);
      if (values.enabled) {
        await assertStripeCheckoutOff(tx, scope);
      }
      const [row] = await tx
        .insert(providerMappings)
        .values({
          id: newId("ppm_", now),
          ...scope,
          providerId: provider.id,
          externalRef: input.externalRef,
          ...values,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      const created = row as MappingRow;
      await recordForPrincipal(tx, principal, {
        action: "provider_mapping.created",
        vendorId: scope.vendorId,
        productId: scope.productId,
        mode: scope.mode,
        at: now,
        data: {
          providerId: provider.id,
          mappingId: created.id,
          externalRef: created.externalRef,
          planId: created.planId,
        },
      });
      return mappingView(created);
    });
  } catch (error) {
    throw isUniqueViolation(error) ? refInUse() : error;
  }
}

async function lockedMapping(tx: Tx, principal: Principal, providerId: string, mappingId: string) {
  const provider = await findProvider(tx, principal, providerId, { lock: "update" });
  const [row] = await tx
    .select()
    .from(providerMappings)
    .where(
      and(
        eq(providerMappings.vendorId, provider.vendorId),
        eq(providerMappings.mode, provider.mode),
        eq(providerMappings.providerId, provider.id),
        eq(providerMappings.id, mappingId),
      ),
    )
    .for("update");
  const ids = principal.productIds;
  if (!row || (ids && !ids.includes(row.productId))) {
    throw new AppError("not_found", MAPPING_NOT_FOUND);
  }
  return row;
}

export async function updateMapping(
  deps: Deps,
  principal: Principal,
  providerId: string,
  mappingId: string,
  patch: MappingPatch,
) {
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    const row = await lockedMapping(tx, principal, providerId, mappingId);
    const next: MappingValues = {
      planId: patch.planId ?? row.planId,
      instances: patch.instances ?? row.instances,
      addons: patch.addons ?? row.addons,
      supportLevelKey: patch.supportLevelKey === undefined ? row.supportLevelKey : patch.supportLevelKey,
      interval: patch.interval === undefined ? row.interval : patch.interval,
      perpetual: patch.perpetual ?? row.perpetual,
      checkoutUrl: patch.checkoutUrl === undefined ? row.checkoutUrl : patch.checkoutUrl,
      enabled: patch.enabled ?? row.enabled,
    };
    const scope = { vendorId: row.vendorId, productId: row.productId, mode: row.mode };
    await assertValidMapping(tx, principal, scope, next);
    if (next.enabled) {
      await assertStripeCheckoutOff(tx, scope);
    }
    const [changed] = await tx
      .update(providerMappings)
      .set({ ...next, updatedAt: now })
      .where(eq(providerMappings.id, row.id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "provider_mapping.updated",
      ...scope,
      at: now,
      data: { providerId, mappingId, changes: Object.keys(patch).sort() },
    });
    return mappingView(changed as MappingRow);
  });
}

export async function deleteMapping(deps: Deps, principal: Principal, providerId: string, mappingId: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    const row = await lockedMapping(tx, principal, providerId, mappingId);
    await tx.delete(providerMappings).where(eq(providerMappings.id, row.id));
    await recordForPrincipal(tx, principal, {
      action: "provider_mapping.deleted",
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      at: now,
      data: { providerId, mappingId, externalRef: row.externalRef },
    });
    return mappingView(row);
  });
}
