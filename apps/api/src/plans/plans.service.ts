import type { PlanKind } from "@marquekey/contracts/enums";
import type { Db, Tx } from "@marquekey/db";
import { type LicenseTerm, type LicensingModel, planEntitlements, plans, WILDCARD_KEY } from "@marquekey/db/plans";
import { storePlans } from "@marquekey/db/store-pricing";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, inArray, type SQL } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { checkMetadata } from "../catalog/catalog.metadata.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import {
  assertFloatingEnabled,
  assertFloatingFits,
  releasePlanLeases,
  unfinishedLicensesOfPlan,
} from "../enterprise/floating-pool/floating-pool.service.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { assertDocumentsFit } from "../infra/document-fit.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { assertProductWritable, ownedProduct } from "../infra/products.ts";
import { archivedFilter, type Reach, resellerMatches, resellerReach } from "../infra/scope.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { resellerProductOf } from "../resellers/resellers.service.ts";
import { assertResellerPlanTerms, resellerTopologyOf } from "./plans.reseller.ts";
import { systemPlan } from "./plans.system.ts";
import { assertCatalogTerms, assertWithinCeilings } from "./plans.terms.ts";

export type PlanRow = typeof plans.$inferSelect;
export type PlanEntitlementRow = typeof planEntitlements.$inferSelect;

const PLANS_ORDER: Keyset = { sort: plans.slug, id: plans.id, direction: "asc" };

const PLAN_NOT_FOUND = defineMessage("plan not found");

export async function planWithEntitlements(
  tx: Db | Tx,
  scope: { vendorId: string; productId: string; mode: string },
  planId: string,
): Promise<{ plan: PlanRow; entitlements: PlanEntitlementRow[] } | null> {
  const [plan] = await tx
    .select()
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        eq(plans.id, planId),
      ),
    );
  if (!plan) {
    return null;
  }
  const entitlements = await tx
    .select()
    .from(planEntitlements)
    .where(
      and(
        eq(planEntitlements.vendorId, scope.vendorId),
        eq(planEntitlements.productId, scope.productId),
        eq(planEntitlements.mode, scope.mode),
        eq(planEntitlements.planId, planId),
      ),
    );
  return { plan, entitlements };
}

export interface PlanTermsInput {
  features: string[];
  wildcard: boolean;
  limits: Record<string, number>;
}

export interface PlanInput extends Partial<PlanTermsInput> {
  slug: string;
  name: string;
  kind?: PlanKind | undefined;
  labels?: Record<string, string> | undefined;
  sellable?: boolean | undefined;
  licensingModel?: LicensingModel | undefined;
  maxActivations?: number | undefined;
  documentSeconds?: number | undefined;
  offlineDocumentSeconds?: number | null | undefined;
  graceSeconds?: number | undefined;
  holdsPlaceUntilExpiry?: boolean | undefined;
  termDefault?: LicenseTerm | undefined;
  metadata?: Record<string, unknown> | null | undefined;
}

export type PlanPatch = Partial<Omit<PlanInput, "slug" | "kind">>;

export function planTermsOf(entitlements: readonly PlanEntitlementRow[]): PlanTermsInput {
  return {
    features: entitlements
      .filter((row) => row.kind === "feature")
      .map((row) => row.key)
      .sort(),
    wildcard: entitlements.some((row) => row.kind === "wildcard"),
    limits: Object.fromEntries(
      entitlements
        .filter((row) => row.kind === "limit")
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .map((row) => [row.key, Number(row.value)]),
    ),
  };
}

export function planView(row: PlanRow, entitlements: readonly PlanEntitlementRow[]) {
  return {
    id: row.id,
    productId: row.productId,
    slug: row.slug,
    name: row.name,
    labels: row.labels,
    kind: row.kind,
    isSystem: row.isSystem,
    sellable: row.sellable,
    licensingModel: row.licensingModel as LicensingModel,
    maxActivations: row.maxActivations,
    documentSeconds: row.documentSeconds,
    offlineDocumentSeconds: row.offlineDocumentSeconds,
    graceSeconds: row.graceSeconds,
    holdsPlaceUntilExpiry: row.holdsPlaceUntilExpiry,
    termDefault: row.termDefault,
    ...planTermsOf(entitlements),
    metadata: row.metadata,
    msv: row.msv,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function entitlementsOf(db: Db | Tx, scope: { vendorId: string; mode: string }, planIds: string[]) {
  if (planIds.length === 0) {
    return new Map<string, PlanEntitlementRow[]>();
  }
  const rows = await db
    .select()
    .from(planEntitlements)
    .where(
      and(
        eq(planEntitlements.vendorId, scope.vendorId),
        eq(planEntitlements.mode, scope.mode),
        inArray(planEntitlements.planId, planIds),
      ),
    );
  const byPlan = new Map<string, PlanEntitlementRow[]>();
  for (const row of rows) {
    byPlan.set(row.planId, [...(byPlan.get(row.planId) ?? []), row]);
  }
  return byPlan;
}

function visiblePlans(
  principal: Pick<Principal, "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds">,
  reach: Reach = "write",
): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(plans.vendorId, principal.vendorId),
    eq(plans.mode, principal.mode),
    resellerReach(plans.resellerId, principal, reach),
    ids ? inArray(plans.productId, [...ids]) : undefined,
  );
}

export async function entitlementsOfPlan(db: Db | Tx, scope: { vendorId: string; mode: string }, planId: string) {
  return (await entitlementsOf(db, scope, [planId])).get(planId) ?? [];
}

export async function ownedPlan(
  db: Db | Tx,
  principal: Pick<Principal, "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds" | "archivedProductIds">,
  id: string,
  lock?: "update" | "share",
  reach: Reach = "write",
) {
  const query = db
    .select()
    .from(plans)
    .where(and(visiblePlans(principal, reach), eq(plans.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", PLAN_NOT_FOUND);
  }
  assertProductWritable(principal, row.productId);
  return row;
}

export async function listPlans(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined; archived?: "include" | "only" | undefined },
) {
  const window = await pageWindow(deps.db, request, "plan_");
  const archived = archivedFilter(plans.archivedAt, request.archived);
  const rows = await deps.db
    .select()
    .from(plans)
    .where(
      and(
        visiblePlans(principal),
        request.productId === undefined ? undefined : eq(plans.productId, request.productId),
        archived,
        afterPosition(window, PLANS_ORDER),
      ),
    )
    .orderBy(...orderOf(PLANS_ORDER))
    .limit(window.limit + 1);
  const shown = rows.slice(0, window.limit);
  const entitlements = await entitlementsOf(
    deps.db,
    { vendorId: principal.vendorId, mode: principal.mode },
    shown.map((row) => row.id),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.slug, id: row.id }),
    (row) => planView(row, entitlements.get(row.id) ?? []),
  );
}

export async function getPlan(deps: BaseDeps, principal: Principal, id: string) {
  const row = await ownedPlan(deps.db, principal, id, undefined, "read");
  const entitlements = await entitlementsOf(deps.db, { vendorId: row.vendorId, mode: row.mode }, [row.id]);
  return planView(row, entitlements.get(row.id) ?? []);
}

function entitlementRows(
  scope: { vendorId: string; productId: string; mode: string },
  id: string,
  terms: PlanTermsInput,
) {
  const base = { ...scope, planId: id };
  return [
    ...[...new Set(terms.features)].map((key) => ({ ...base, kind: "feature" as const, key, value: null })),
    ...(terms.wildcard ? [{ ...base, kind: "wildcard" as const, key: WILDCARD_KEY, value: null }] : []),
    ...Object.entries(terms.limits).map(([key, value]) => ({ ...base, kind: "limit" as const, key, value })),
  ];
}

async function checkPlan(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string; resellerId: string | null },
  plan: {
    kind: PlanKind;
    maxActivations: number;
    metadata: Record<string, unknown> | null;
  } & PlanTermsInput,
) {
  const ceiling = (await readSettings(tx, ["plans.maxActivationsCeiling"]))["plans.maxActivationsCeiling"];
  if (plan.maxActivations > ceiling) {
    throw new AppError(
      "invalid_request",
      defineMessage("maxActivations: a plan allows at most {max} activations"),
      {
        max: ceiling,
      },
      { setting: "maxActivations" },
    );
  }
  assertCatalogTerms(await activeCatalog(tx, scope), plan);
  if (plan.kind === "reseller") {
    resellerTopologyOf(plan.metadata);
    return { msv: null };
  }
  await assertWithinCeilings(tx, scope, plan);
  return checkMetadata(tx, scope, plan.metadata, { partial: true });
}

function exists() {
  return new AppError(
    "plan_exists",
    defineMessage("a plan with this slug already exists in this product"),
    {},
    { setting: "slug" },
  );
}

async function insertPlan(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string; resellerId: string | null },
  values: Omit<typeof plans.$inferInsert, "id" | "vendorId" | "productId" | "mode" | "resellerId">,
  terms: PlanTermsInput,
  now: Date,
) {
  const [counted] = await tx
    .select({ total: count() })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        resellerMatches(plans.resellerId, scope),
      ),
    );
  const limit = (await readSettings(tx, ["plans.maxPerProduct"]))["plans.maxPerProduct"];
  if ((counted?.total ?? 0) >= limit) {
    throw new AppError(
      "invalid_request",
      defineMessage("this product already has {limit} plans in this mode"),
      { limit },
      { limit },
    );
  }
  const id = newId("plan_", now);
  const [row] = await tx
    .insert(plans)
    .values({ ...values, id, ...scope, createdAt: now, updatedAt: now })
    .returning();
  const rows = entitlementRows(scope, id, terms);
  if (rows.length > 0) {
    await tx.insert(planEntitlements).values(rows);
  }
  return row as PlanRow;
}

async function assertKindAllowed(deps: Deps, tx: Tx, principal: Principal, kind: PlanKind, input: PlanInput) {
  if (kind === "reseller") {
    if (principal.resellerId !== null) {
      throw new AppError("forbidden", defineMessage("a reseller can not sell the right to resell"));
    }
    assertResellerPlanTerms(input);
    await assertCapabilityEnabled({ ...deps, db: tx }, "resellers.issuers", principal.vendorId);
  }
  if (input.licensingModel === "floating") {
    await assertFloatingEnabled(deps, tx, principal.vendorId);
  }
}

function fitDocuments(tx: Tx, kind: PlanKind, target: Parameters<typeof assertDocumentsFit>[1]) {
  return kind === "license" ? assertDocumentsFit(tx, target) : Promise.resolve();
}

export async function createPlan(deps: Deps, principal: Principal, productId: string, input: PlanInput) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const product = await ownedProduct(tx, principal, productId, "update");
      if (product.archivedAt !== null) {
        throw new AppError("product_archived", defineMessage("the product is archived"));
      }
      if (principal.resellerId !== null && (await resellerProductOf(tx, principal)) !== productId) {
        throw new AppError("not_found", defineMessage("product not found"));
      }
      const scope = { vendorId: principal.vendorId, productId, mode: principal.mode };
      const kind = input.kind ?? "license";
      await assertKindAllowed(deps, tx, principal, kind, input);
      const defaults = await readVendorSettings(tx, principal.vendorId, [
        "documents.defaultSeconds",
        "documents.graceDefaultSeconds",
      ]);
      const terms: PlanTermsInput = {
        features: input.features ?? [],
        wildcard: input.wildcard ?? false,
        limits: input.limits ?? {},
      };
      const maxActivations = input.maxActivations ?? 1;
      const metadata = input.metadata ?? null;
      await assertLanguageCount(tx, { labels: input.labels });
      const { msv } = await checkPlan(
        tx,
        { ...scope, resellerId: principal.resellerId },
        { ...terms, kind, maxActivations, metadata },
      );
      const row = await insertPlan(
        tx,
        { ...scope, resellerId: principal.resellerId },
        {
          slug: input.slug,
          name: input.name,
          kind,
          labels: input.labels ?? {},
          sellable: input.sellable ?? true,
          licensingModel: input.licensingModel ?? "node_locked",
          maxActivations,
          documentSeconds: input.documentSeconds ?? defaults["documents.defaultSeconds"],
          offlineDocumentSeconds: input.offlineDocumentSeconds ?? null,
          graceSeconds: input.graceSeconds ?? defaults["documents.graceDefaultSeconds"],
          holdsPlaceUntilExpiry: input.holdsPlaceUntilExpiry ?? true,
          termDefault: input.termDefault ?? "fixed",
          metadata,
          msv,
        },
        terms,
        now,
      );
      await fitDocuments(tx, kind, { ...scope, planId: row.id });
      await recordForPrincipal(tx, principal, {
        action: "plan.created",
        vendorId: principal.vendorId,
        productId,
        mode: principal.mode,
        at: now,
        data: { planId: row.id, slug: row.slug },
      });
      return planView(row, (await entitlementsOf(tx, scope, [row.id])).get(row.id) ?? []);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists() : error;
    });
}

function assertTermsEditable(plan: PlanRow, patch: PlanPatch) {
  const terms = [patch.features, patch.wildcard, patch.limits, patch.licensingModel];
  if (plan.isSystem && terms.some((value) => value !== undefined)) {
    throw systemPlan();
  }
  if (plan.kind === "reseller") {
    assertResellerPlanTerms(patch);
  }
}

async function applyLicensingModel(deps: Deps, tx: Tx, principal: Principal, before: PlanRow, patch: PlanPatch) {
  const model = patch.licensingModel ?? (before.licensingModel as LicensingModel);
  if (model === before.licensingModel) {
    return model;
  }
  const actor = principalActor(principal);
  const at = deps.now();
  if (model === "floating") {
    const licenses = await unfinishedLicensesOfPlan(tx, before, at);
    await assertFloatingFits(deps, tx, { vendorId: before.vendorId, adding: Math.max(licenses, 1), actor });
    return model;
  }
  await releasePlanLeases(tx, actor, before, at);
  return model;
}

async function replaceEntitlements(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string },
  id: string,
  terms: PlanTermsInput,
) {
  await tx
    .delete(planEntitlements)
    .where(
      and(
        eq(planEntitlements.vendorId, scope.vendorId),
        eq(planEntitlements.productId, scope.productId),
        eq(planEntitlements.mode, scope.mode),
        eq(planEntitlements.planId, id),
      ),
    );
  const rows = entitlementRows(scope, id, terms);
  if (rows.length > 0) {
    await tx.insert(planEntitlements).values(rows);
  }
}

export async function updatePlan(deps: Deps, principal: Principal, id: string, patch: PlanPatch) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedPlan(tx, principal, id, "update");
    await assertLanguageCount(tx, { labels: patch.labels });
    assertTermsEditable(before, patch);
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    const current = planTermsOf((await entitlementsOf(tx, scope, [id])).get(id) ?? []);
    const terms: PlanTermsInput = {
      features: patch.features ?? current.features,
      wildcard: patch.wildcard ?? current.wildcard,
      limits: patch.limits ?? current.limits,
    };
    const maxActivations = patch.maxActivations ?? before.maxActivations;
    const licensingModel = await applyLicensingModel(deps, tx, principal, before, patch);
    const metadata = patch.metadata === undefined ? before.metadata : patch.metadata;
    const { msv } = await checkPlan(
      tx,
      { ...scope, resellerId: before.resellerId },
      { ...terms, kind: before.kind, maxActivations, metadata },
    );
    const values = {
      name: patch.name ?? before.name,
      labels: patch.labels ?? before.labels,
      sellable: patch.sellable ?? before.sellable,
      licensingModel,
      maxActivations,
      documentSeconds: patch.documentSeconds ?? before.documentSeconds,
      offlineDocumentSeconds:
        patch.offlineDocumentSeconds === undefined ? before.offlineDocumentSeconds : patch.offlineDocumentSeconds,
      graceSeconds: patch.graceSeconds ?? before.graceSeconds,
      holdsPlaceUntilExpiry: patch.holdsPlaceUntilExpiry ?? before.holdsPlaceUntilExpiry,
      termDefault: patch.termDefault ?? before.termDefault,
      metadata,
      msv,
    };
    const changed = Object.entries(values)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof PlanRow]))
      .map(([key]) => key);
    const termsChanged = JSON.stringify(terms) !== JSON.stringify(current);
    if (termsChanged) {
      await replaceEntitlements(tx, scope, id, terms);
      changed.push("terms");
    }
    if (changed.length === 0) {
      return planView(before, (await entitlementsOf(tx, scope, [id])).get(id) ?? []);
    }
    const [row] = await tx
      .update(plans)
      .set({ ...values, updatedAt: now })
      .where(eq(plans.id, id))
      .returning();
    if (changed.includes("terms") || changed.includes("metadata")) {
      await fitDocuments(tx, before.kind, { ...scope, planId: id });
    }
    await recordForPrincipal(tx, principal, {
      action: "plan.updated",
      ...scope,
      at: now,
      data: { planId: id, changed },
    });
    return planView(row as PlanRow, (await entitlementsOf(tx, scope, [id])).get(id) ?? []);
  });
}

export async function setPlanArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedPlan(tx, principal, id, "update");
    if (before.isSystem && archived) {
      throw systemPlan();
    }
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    const entitlements = (await entitlementsOf(tx, scope, [id])).get(id) ?? [];
    if ((before.archivedAt !== null) === archived) {
      return planView(before, entitlements);
    }
    if (archived) {
      const [published] = await tx
        .select({ id: storePlans.id })
        .from(storePlans)
        .where(
          and(
            eq(storePlans.vendorId, scope.vendorId),
            eq(storePlans.productId, scope.productId),
            eq(storePlans.mode, scope.mode),
            eq(storePlans.planId, id),
            eq(storePlans.isPublished, true),
          ),
        )
        .limit(1);
      if (published) {
        throw new AppError("plan_in_store", defineMessage("published store plans use this plan"));
      }
    }
    const [row] = await tx
      .update(plans)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(eq(plans.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: archived ? "plan.archived" : "plan.updated",
      ...scope,
      at: now,
      data: archived ? { planId: id } : { planId: id, changed: ["unarchived"] },
    });
    return planView(row as PlanRow, entitlements);
  });
}

export async function copyPlanToLive(deps: Deps, principal: Principal, id: string) {
  if (principal.mode !== "test") {
    throw new AppError(
      "mode_mismatch",
      defineMessage("switch to test mode to copy a plan to live"),
      {},
      { mode: "test" },
    );
  }
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const source = await ownedPlan(tx, principal, id, "share");
      if (source.licensingModel === "floating") {
        await assertFloatingEnabled(deps, tx, principal.vendorId);
      }
      const sourceScope = { vendorId: source.vendorId, productId: source.productId, mode: source.mode };
      await ownedProduct(tx, principal, source.productId, "update");
      const terms = planTermsOf((await entitlementsOf(tx, sourceScope, [id])).get(id) ?? []);
      const target = { vendorId: source.vendorId, productId: source.productId, mode: "live" };
      const { msv } = await checkPlan(
        tx,
        { ...target, resellerId: source.resellerId },
        {
          ...terms,
          kind: source.kind,
          maxActivations: source.maxActivations,
          metadata: source.metadata,
        },
      );
      const row = await insertPlan(
        tx,
        { ...target, resellerId: source.resellerId },
        {
          slug: source.slug,
          name: source.name,
          labels: source.labels,
          kind: source.kind,
          sellable: source.sellable,
          licensingModel: source.licensingModel,
          maxActivations: source.maxActivations,
          documentSeconds: source.documentSeconds,
          offlineDocumentSeconds: source.offlineDocumentSeconds,
          graceSeconds: source.graceSeconds,
          holdsPlaceUntilExpiry: source.holdsPlaceUntilExpiry,
          termDefault: source.termDefault,
          metadata: source.metadata,
          msv,
        },
        terms,
        now,
      );
      await fitDocuments(tx, source.kind, { ...target, planId: row.id });
      await recordForPrincipal(tx, principal, {
        action: "plan.copied_to_live",
        ...target,
        at: now,
        data: { planId: row.id, sourcePlanId: source.id, slug: row.slug },
      });
      return planView(row, (await entitlementsOf(tx, target, [row.id])).get(row.id) ?? []);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists() : error;
    });
}
