import type { Db } from "@marquekey/db";
import { productHosts } from "@marquekey/db/product-hosts";
import { type ResellerStatus, resellers } from "@marquekey/db/resellers";
import { ANY_FEATURE } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { generateSecret } from "@marquekey/platform/secrets";
import { and, count, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { principalActor, recordEvent, recordForPrincipal } from "../../audit/audit.service.ts";
import { capabilityLimit, limitReachedInTransaction } from "../../capabilities/capabilities.service.ts";
import { activeCatalog } from "../../catalog/catalog.terms.ts";
import type { Actor, Deps, Principal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { assertCatalogTerms } from "../../plans/plans.terms.ts";
import { cancelResellerSubscriptions } from "../../stripe-connections/stripe-connections.service.ts";
import { type ResellerIssuerView, resellerIssuersOf, revocationReachOf } from "../../trust/trust.resellers.ts";
import { ResellerCeiling, type ResellerCeilingInput } from "./resellers.schemas.ts";

export type ResellerRow = typeof resellers.$inferSelect;

type ResellerScope = Pick<Principal, "vendorId" | "mode" | "resellerId" | "apiKey" | "productIds">;

const RESELLERS_ORDER: Keyset = { sort: resellers.createdAt, id: resellers.id, direction: "desc" };

const RESELLER_NOT_FOUND = defineMessage("reseller not found");

export function resellerNotFound() {
  return new AppError("not_found", RESELLER_NOT_FOUND);
}

function visibleResellers(principal: ResellerScope) {
  const ids = principal.productIds;
  return and(
    eq(resellers.vendorId, principal.vendorId),
    eq(resellers.mode, principal.mode),
    principal.resellerId === null ? undefined : eq(resellers.id, principal.resellerId),
    ids ? inArray(resellers.productId, [...ids]) : undefined,
  );
}

export async function ownedReseller(
  db: Db | Tx,
  principal: ResellerScope,
  id: string,
  lock?: "update",
): Promise<ResellerRow> {
  const query = db
    .select()
    .from(resellers)
    .where(and(visibleResellers(principal), eq(resellers.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw resellerNotFound();
  }
  return row;
}

export function resellerScope(row: Pick<ResellerRow, "vendorId" | "productId" | "mode">) {
  return { vendorId: row.vendorId, productId: row.productId, mode: row.mode };
}

export function ceilingOf(row: Pick<ResellerRow, "ceiling">): ResellerCeilingInput {
  return ResellerCeiling.parse(row.ceiling);
}

async function currentIssuers(db: Db | Tx, rows: readonly ResellerRow[]) {
  const current = new Map<string, ResellerIssuerView>();
  if (rows.length === 0) {
    return current;
  }
  const issuers = await resellerIssuersOf(
    db,
    rows[0]?.vendorId ?? "",
    rows.map((row) => row.id),
  );
  for (const issuer of issuers) {
    const known = current.get(issuer.resellerId);
    if (!known || (known.status !== "active" && issuer.status === "active")) {
      current.set(issuer.resellerId, issuer);
    }
  }
  return current;
}

function resellerView(row: ResellerRow, issuer: ResellerIssuerView | undefined) {
  return {
    id: row.id,
    productId: row.productId,
    mode: row.mode,
    slug: row.slug,
    name: row.name,
    topology: row.topology,
    status: row.status,
    vendorAccess: row.vendorAccess,
    ceiling: ceilingOf(row),
    planId: row.planId,
    srcHostId: row.srcHostId,
    reportPullUrl: row.reportPullUrl,
    contactEmail: row.contactEmail,
    createdAt: row.createdAt.toISOString(),
    issuer: issuer
      ? {
          kid: issuer.kid,
          status: issuer.status,
          nbf: issuer.nbf?.toISOString() ?? null,
          exp: issuer.exp?.toISOString() ?? null,
        }
      : null,
    cutoffAt:
      row.topology === "server" && issuer?.status === "active"
        ? (revocationReachOf(issuer)?.toISOString() ?? null)
        : null,
  };
}

export async function viewOf(db: Db | Tx, row: ResellerRow) {
  return resellerView(row, (await currentIssuers(db, [row])).get(row.id));
}

export async function listResellers(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "rsl_");
  const rows = await deps.db
    .select()
    .from(resellers)
    .where(
      and(
        visibleResellers(principal),
        request.productId ? eq(resellers.productId, request.productId) : undefined,
        afterPosition(window, RESELLERS_ORDER),
      ),
    )
    .orderBy(...orderOf(RESELLERS_ORDER))
    .limit(window.limit + 1);
  const issuers = await currentIssuers(deps.db, rows.slice(0, window.limit));
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => resellerView(row, issuers.get(row.id)),
  );
}

export async function getReseller(deps: Deps, principal: Principal, id: string) {
  return viewOf(deps.db, await ownedReseller(deps.db, principal, id));
}

async function assertCeilingFits(
  tx: Tx,
  scope: { vendorId: string; productId: string },
  ceiling: ResellerCeilingInput,
) {
  const catalog = await activeCatalog(tx, scope);
  assertCatalogTerms(catalog, {
    features: ceiling.features.filter((code) => code !== ANY_FEATURE),
    wildcard: ceiling.features.includes(ANY_FEATURE),
    limits: ceiling.limits,
  });
}

export function slugTaken() {
  return new AppError(
    "reseller_exists",
    defineMessage("another reseller of this product and mode has this slug"),
    {},
    { setting: "slug" },
  );
}

export function newExchangeToken() {
  return generateSecret(KEY_PREFIXES.resellerExchangeToken.prefix);
}

export interface ResellerCreateInput {
  productId: string;
  slug: string;
  name: string;
  topology?: ResellerRow["topology"] | undefined;
  contactEmail: string;
  ceiling?: ResellerCeilingInput | undefined;
  planId?: string | undefined;
}

export interface NewResellerValues {
  id: string;
  vendorId: string;
  productId: string;
  mode: string;
  slug: string;
  name: string;
  topology: ResellerRow["topology"];
  contactEmail: string;
  ceiling: ResellerCeilingInput;
  planId: string | null;
  paidThroughAt: Date | null;
  exchangeTokenHash: string | null;
  createdAt: Date;
}

async function assertResellerFits(deps: Deps, tx: Tx, vendorId: string, actor: Actor) {
  const gate = { ...deps, db: tx };
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`resellers:${vendorId}`}))`);
  const limit = await capabilityLimit(gate, "resellers", vendorId);
  if (limit === null) {
    return;
  }
  const [used] = await tx
    .select({ value: count() })
    .from(resellers)
    .where(and(eq(resellers.vendorId, vendorId), ne(resellers.status, "ended")));
  const taken = used?.value ?? 0;
  if (taken >= limit) {
    throw await limitReachedInTransaction(gate, { vendorId, limitKey: "resellers", used: taken, actor }, limit);
  }
}

export async function insertResellerWithin(
  deps: Deps,
  tx: Tx,
  values: NewResellerValues,
  actor: Actor,
  sale: "enforced" | "paid" = "enforced",
): Promise<ResellerRow> {
  await assertCeilingFits(tx, values, values.ceiling);
  if (sale === "enforced") {
    await assertResellerFits(deps, tx, values.vendorId, actor);
  }
  const [row] = await tx
    .insert(resellers)
    .values({ ...values, status: "pending_certificate", vendorAccess: "aggregate", ceiling: { ...values.ceiling } })
    .returning();
  return row as ResellerRow;
}

export interface ResellerPatchInput {
  name?: string | undefined;
  contactEmail?: string | undefined;
  ceiling?: ResellerCeilingInput | undefined;
  vendorAccess?: ResellerRow["vendorAccess"] | undefined;
}

function vendorAccessOnlyByReseller() {
  return new AppError(
    "forbidden",
    defineMessage("only an admin of the reseller changes what the vendor sees; the vendor changes the rest"),
  );
}

export async function updateReseller(deps: Deps, principal: Principal, id: string, patch: ResellerPatchInput) {
  const isReseller = principal.resellerId !== null;
  const touchesVendorFields =
    patch.name !== undefined || patch.contactEmail !== undefined || patch.ceiling !== undefined;
  if (isReseller ? touchesVendorFields : patch.vendorAccess !== undefined) {
    throw vendorAccessOnlyByReseller();
  }
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedReseller(tx, principal, id, "update");
    if (patch.ceiling) {
      if (before.planId !== null) {
        throw new AppError(
          "invalid_request",
          defineMessage("ceiling: this reseller takes its ceiling from its plan; edit the plan or change it"),
          {},
          { setting: "ceiling" },
        );
      }
      await assertCeilingFits(tx, before, patch.ceiling);
    }
    const changes = {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.contactEmail === undefined ? {} : { contactEmail: patch.contactEmail }),
      ...(patch.ceiling === undefined ? {} : { ceiling: { ...patch.ceiling } }),
      ...(patch.vendorAccess === undefined ? {} : { vendorAccess: patch.vendorAccess }),
    };
    const changed = Object.keys(changes).sort();
    if (changed.length === 0) {
      return viewOf(tx, before);
    }
    const [row] = await tx.update(resellers).set(changes).where(eq(resellers.id, before.id)).returning();
    await recordForPrincipal(tx, principal, {
      action: "reseller.updated",
      ...resellerScope(before),
      resellerId: before.id,
      at: now,
      data: {
        resellerId: before.id,
        changed,
        ...(patch.vendorAccess === undefined ? {} : { vendorAccess: patch.vendorAccess }),
      },
    });
    return viewOf(tx, row as ResellerRow);
  });
}

const TRANSITIONS = {
  suspend: { from: ["active"], to: "suspended", action: "reseller.suspended" },
  resume: { from: ["suspended"], to: "active", action: "reseller.resumed" },
  end: { from: ["pending_certificate", "active", "suspended"], to: "ended", action: "reseller.ended" },
} as const satisfies Record<
  string,
  {
    from: readonly ResellerStatus[];
    to: ResellerStatus;
    action: "reseller.suspended" | "reseller.resumed" | "reseller.ended";
  }
>;

export type ResellerTransition = keyof typeof TRANSITIONS;

export async function transitionReseller(deps: Deps, principal: Principal, id: string, transition: ResellerTransition) {
  const rule = TRANSITIONS[transition];
  const current = await ownedReseller(deps.db, principal, id);
  const isAllowed = (rule.from as readonly ResellerStatus[]).includes(current.status);
  if (!isAllowed) {
    throw new AppError("invalid_transition", defineMessage("a {status} reseller cannot {transition}"), {
      status: current.status,
      transition,
    });
  }
  const canceled =
    transition === "end" ? await cancelResellerSubscriptions(deps, current, principalActor(principal)) : 0;
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedReseller(tx, principal, id, "update");
    if (!(rule.from as readonly ResellerStatus[]).includes(before.status)) {
      throw new AppError("invalid_transition", defineMessage("a {status} reseller cannot {transition}"), {
        status: before.status,
        transition,
      });
    }
    const [row] = await tx.update(resellers).set({ status: rule.to }).where(eq(resellers.id, before.id)).returning();
    await recordForPrincipal(tx, principal, {
      action: rule.action,
      ...resellerScope(before),
      resellerId: before.id,
      at: now,
      data: { resellerId: before.id, from: before.status, ...(transition === "end" ? { canceled } : {}) },
    });
    return viewOf(tx, row as ResellerRow);
  });
}

export async function endResellerByPlan(tx: Tx, row: ResellerRow, at: Date, reason: string) {
  if (row.status === "ended") {
    return false;
  }
  await tx
    .update(resellers)
    .set({ status: "ended" })
    .where(and(eq(resellers.vendorId, row.vendorId), eq(resellers.id, row.id)));
  await recordEvent(
    tx,
    { type: "system" },
    {
      action: "reseller.ended",
      ...resellerScope(row),
      resellerId: row.id,
      at,
      data: { resellerId: row.id, from: row.status, reason },
    },
  );
  return true;
}

export async function suspendResellerByPayment(tx: Tx, row: ResellerRow, at: Date, reason: string) {
  if (row.status === "suspended" || row.status === "ended") {
    return false;
  }
  await tx
    .update(resellers)
    .set({ status: "suspended" })
    .where(and(eq(resellers.vendorId, row.vendorId), eq(resellers.id, row.id)));
  await recordEvent(
    tx,
    { type: "system" },
    {
      action: "reseller.suspended",
      ...resellerScope(row),
      resellerId: row.id,
      at,
      data: { resellerId: row.id, from: row.status, reason },
    },
  );
  return true;
}

export async function markResellerCertified(tx: Tx, row: ResellerRow) {
  if (row.status !== "pending_certificate") {
    return;
  }
  await tx.update(resellers).set({ status: "active" }).where(eq(resellers.id, row.id));
}

export async function assertResellerIssues(tx: Tx, scope: { vendorId: string; mode: string }, resellerId: string) {
  const [row] = await tx
    .select({ status: resellers.status, topology: resellers.topology, productId: resellers.productId })
    .from(resellers)
    .where(and(eq(resellers.vendorId, scope.vendorId), eq(resellers.mode, scope.mode), eq(resellers.id, resellerId)));
  if (!row) {
    throw resellerNotFound();
  }
  if (row.status === "suspended" || row.status === "ended") {
    throw new AppError("reseller_inactive", defineMessage("the reseller is {status}; it issues no new licenses"), {
      status: row.status,
    });
  }
  if (row.status === "pending_certificate") {
    throw new AppError(
      "reseller_certificate_missing",
      defineMessage("the reseller has no active issuer certified by the root of this product"),
    );
  }
  if (row.topology !== "tenant") {
    return;
  }
  const [host] = await tx
    .select({ id: productHosts.id })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.vendorId, scope.vendorId),
        eq(productHosts.productId, row.productId),
        eq(productHosts.resellerId, resellerId),
        isNotNull(productHosts.verifiedAt),
        isNull(productHosts.retiredAt),
      ),
    )
    .limit(1);
  if (!host) {
    throw new AppError(
      "reseller_host_missing",
      defineMessage("the reseller issues licenses once its host is verified"),
    );
  }
}
