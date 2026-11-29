import type { Db, Tx } from "@marquekey/db";
import { type AddonKind, addons } from "@marquekey/db/store-pricing";
import { type ApiMessage, defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { archivedFilter } from "../infra/scope.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { assertWithinCeilings } from "../plans/plans.terms.ts";
import { type StoreScope, writableProduct } from "../prices/prices.scope.ts";

export type AddonRow = typeof addons.$inferSelect;

const ADDONS_ORDER: Keyset = { sort: addons.createdAt, id: addons.id, direction: "asc" };

export function addonView(row: AddonRow) {
  return {
    id: row.id,
    productId: row.productId,
    kind: row.kind as AddonKind,
    limitKey: row.limitKey,
    unitMonthly: row.unitMonthly,
    unitOnce: row.unitOnce,
    maxUnits: row.maxUnits,
    requiresFeature: row.requiresFeature,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function visible(principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "productIds">): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(addons.vendorId, principal.vendorId),
    eq(addons.mode, principal.mode),
    ids ? inArray(addons.productId, [...ids]) : undefined,
  );
}

async function ownedAddon(db: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(addons)
    .where(and(visible(principal), eq(addons.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("add-on not found"));
  }
  return row;
}

export async function listAddons(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & {
    productId?: string | undefined;
    kind?: AddonKind | undefined;
    archived?: "include" | "only" | undefined;
  },
) {
  const window = await pageWindow(deps.db, request, "add_");
  const rows = await deps.db
    .select()
    .from(addons)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(addons.productId, request.productId),
        request.kind === undefined ? undefined : eq(addons.kind, request.kind),
        archivedFilter(addons.archivedAt, request.archived),
        afterPosition(window, ADDONS_ORDER),
      ),
    )
    .orderBy(...orderOf(ADDONS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), addonView);
}

export async function getAddon(deps: BaseDeps, principal: Principal, id: string) {
  return addonView(await ownedAddon(deps.db, principal, id));
}

export interface AddonTerms {
  kind: AddonKind;
  limitKey: string | null;
  unitMonthly: number | null;
  unitOnce: number | null;
  maxUnits: number;
  requiresFeature: string | null;
}

const invalidAddon = (detail: ApiMessage) => new AppError("invalid_addon", detail);

async function checkTerms(tx: Tx, scope: StoreScope, terms: AddonTerms) {
  const priced = terms.unitMonthly !== null || terms.unitOnce !== null;
  if (terms.kind === "limit") {
    if (!priced) {
      throw invalidAddon(defineMessage("a limit add-on needs a monthly or a one-time price per unit"));
    }
  } else if (terms.kind === "instances") {
    if (terms.unitOnce === null || terms.unitMonthly !== null) {
      throw invalidAddon(defineMessage("an instances add-on is priced per instance once, on perpetual licenses only"));
    }
  } else if (priced) {
    throw invalidAddon(defineMessage("a support add-on is priced by the support levels"));
  }
  if (terms.kind !== "limit" && terms.requiresFeature !== null) {
    throw invalidAddon(defineMessage("only a limit add-on can require a feature"));
  }
  const catalog = await activeCatalog(tx, scope);
  if (terms.requiresFeature !== null && !catalog.features.has(terms.requiresFeature)) {
    throw new AppError("invalid_terms", defineMessage("unknown feature {key}"), { key: terms.requiresFeature });
  }
  if (terms.kind === "limit") {
    if (!catalog.limits.has(terms.limitKey as string)) {
      throw new AppError("invalid_terms", defineMessage("unknown limit {key}"), { key: terms.limitKey });
    }
    await assertWithinCeilings(tx, scope, {
      features: [],
      limits: { [terms.limitKey as string]: terms.maxUnits },
      maxActivations: 1,
    });
  } else if (terms.kind === "instances") {
    await assertWithinCeilings(tx, scope, { features: [], limits: {}, maxActivations: terms.maxUnits });
  }
}

async function assertUnique(tx: Tx, scope: StoreScope, terms: AddonTerms, exceptId: string | null) {
  const rows = await tx
    .select({ id: addons.id })
    .from(addons)
    .where(
      and(
        eq(addons.vendorId, scope.vendorId),
        eq(addons.productId, scope.productId),
        eq(addons.mode, scope.mode),
        eq(addons.kind, terms.kind),
        terms.limitKey === null ? isNull(addons.limitKey) : eq(addons.limitKey, terms.limitKey),
        isNull(addons.archivedAt),
      ),
    );
  if (rows.some((row) => row.id !== exceptId)) {
    throw invalidAddon(defineMessage("an add-on of this kind and limit already exists"));
  }
}

export interface AddonInput {
  kind: AddonKind;
  limitKey?: string | undefined;
  unitMonthly?: number | null | undefined;
  unitOnce?: number | null | undefined;
  maxUnits: number;
  requiresFeature?: string | null | undefined;
}

export async function createAddon(deps: BaseDeps, principal: Principal, productId: string, input: AddonInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const scope = await writableProduct(tx, principal, productId);
    if ((input.kind === "limit") !== (input.limitKey !== undefined)) {
      throw invalidAddon(defineMessage("a limit add-on takes limitKey and the other kinds do not"));
    }
    const catalog = await activeCatalog(tx, scope);
    const limitFeature =
      input.limitKey === undefined ? null : (catalog.limits.get(input.limitKey)?.featureCode ?? null);
    const terms: AddonTerms = {
      kind: input.kind,
      limitKey: input.limitKey ?? null,
      unitMonthly: input.unitMonthly ?? null,
      unitOnce: input.unitOnce ?? null,
      maxUnits: input.maxUnits,
      requiresFeature: input.requiresFeature ?? limitFeature,
    };
    const limit = (await readVendorSettings(tx, principal.vendorId, ["store.maxAddonsPerProduct"]))[
      "store.maxAddonsPerProduct"
    ];
    const [counted] = await tx
      .select({ total: count() })
      .from(addons)
      .where(
        and(
          eq(addons.vendorId, scope.vendorId),
          eq(addons.productId, scope.productId),
          eq(addons.mode, scope.mode),
          isNull(addons.archivedAt),
        ),
      );
    if ((counted?.total ?? 0) >= limit) {
      throw new AppError(
        "invalid_request",
        defineMessage("this product already has {limit} add-ons in this mode"),
        { limit },
        { limit },
      );
    }
    await checkTerms(tx, scope, terms);
    await assertUnique(tx, scope, terms, null);
    const [row] = await tx
      .insert(addons)
      .values({ id: newId("add_", now), ...scope, ...terms, createdAt: now, updatedAt: now })
      .returning();
    const created = row as AddonRow;
    await recordForPrincipal(tx, principal, {
      action: "addon.created",
      ...scope,
      at: now,
      data: { addonId: created.id, kind: created.kind, limitKey: created.limitKey },
    });
    return addonView(created);
  });
}

export type AddonPatch = Partial<Pick<AddonTerms, "unitMonthly" | "unitOnce" | "maxUnits" | "requiresFeature">>;

export async function updateAddon(deps: BaseDeps, principal: Principal, id: string, patch: AddonPatch) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedAddon(tx, principal, id, "update");
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    const terms: AddonTerms = {
      kind: before.kind as AddonKind,
      limitKey: before.limitKey,
      unitMonthly: patch.unitMonthly === undefined ? before.unitMonthly : patch.unitMonthly,
      unitOnce: patch.unitOnce === undefined ? before.unitOnce : patch.unitOnce,
      maxUnits: patch.maxUnits ?? before.maxUnits,
      requiresFeature: patch.requiresFeature === undefined ? before.requiresFeature : patch.requiresFeature,
    };
    const changed = (Object.keys(patch) as (keyof AddonPatch)[]).filter((key) => terms[key] !== before[key]);
    if (changed.length === 0) {
      return addonView(before);
    }
    await checkTerms(tx, scope, terms);
    const [row] = await tx
      .update(addons)
      .set({
        unitMonthly: terms.unitMonthly,
        unitOnce: terms.unitOnce,
        maxUnits: terms.maxUnits,
        requiresFeature: terms.requiresFeature,
        updatedAt: now,
      })
      .where(eq(addons.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "addon.updated",
      ...scope,
      at: now,
      data: { addonId: id, changed },
    });
    return addonView(row as AddonRow);
  });
}

export async function setAddonArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedAddon(tx, principal, id, "update");
    if ((before.archivedAt !== null) === archived) {
      return addonView(before);
    }
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    if (!archived) {
      await writableProduct(tx, principal, before.productId);
      await assertUnique(tx, scope, { ...before, kind: before.kind as AddonKind }, before.id);
    }
    const [row] = await tx
      .update(addons)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(eq(addons.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: archived ? "addon.archived" : "addon.updated",
      ...scope,
      at: now,
      data: archived ? { addonId: id } : { addonId: id, changed: ["unarchived"] },
    });
    return addonView(row as AddonRow);
  });
}
