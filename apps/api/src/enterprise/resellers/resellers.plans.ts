import { resellerIssuers } from "@marquekey/db/enterprise/resellers";
import { productModes } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { stripeConnections } from "@marquekey/db/stripe";
import { subscriptions } from "@marquekey/db/subscriptions";
import { defineMessage } from "@marquekey/i18n";
import { DOCS_ORIGIN } from "@marquekey/platform/entries";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { hashSecret } from "@marquekey/platform/secrets";
import { and, count, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { principalActor, recordEvent, recordForPrincipal } from "../../audit/audit.service.ts";
import { capabilityLimit, capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { type Actor, type Deps, type Principal, scopeOf, type Tx } from "../../infra/context.ts";
import { AppError, isUniqueViolation } from "../../infra/errors.ts";
import { enqueueEmail } from "../../infra/mailer.ts";
import { ownedProduct } from "../../infra/products.ts";
import { inviteToReseller } from "../../invitations/invitations.service.ts";
import { resellerTopologyOf } from "../../plans/plans.reseller.ts";
import { type PlanEntitlementRow, type PlanRow, planWithEntitlements } from "../../plans/plans.service.ts";
import {
  cancelResellerSubscriptions,
  connectionClient,
  stripeFailure,
} from "../../stripe-connections/stripe-connections.service.ts";
import { LIVE_SUBSCRIPTION_STATUSES } from "../../subscriptions/subscriptions.service.ts";
import { modeOf } from "../../trust/trust.service.ts";
import { planNotPurchasable } from "../floating-pool/floating-pool.service.ts";
import { ceilingOfPlan } from "./resellers.ceiling.ts";
import { certifyNewIssuer } from "./resellers.issuers.ts";
import { checkResellerIssuer } from "./resellers.renewal.ts";
import {
  endResellerByPlan,
  insertResellerWithin,
  type NewResellerValues,
  newExchangeToken,
  ownedReseller,
  type ResellerCreateInput,
  type ResellerRow,
  resellerScope,
  slugTaken,
  viewOf,
} from "./resellers.service.ts";

const SYSTEM: Actor = { type: "system" };
const OWN_SERVER_GUIDE = `${DOCS_ORIGIN}/guides/resellers-own-server`;

interface ResellerPlan {
  plan: PlanRow;
  entitlements: PlanEntitlementRow[];
}

function planNotFound() {
  return new AppError("not_found", defineMessage("plan not found"));
}

export async function resellerPlanFor(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string },
  planId: string,
  sale: "new" | "paid" = "new",
): Promise<ResellerPlan> {
  const found = await planWithEntitlements(tx, scope, planId);
  if (!found || found.plan.resellerId !== null) {
    throw planNotFound();
  }
  if (found.plan.kind !== "reseller") {
    throw new AppError(
      "invalid_request",
      defineMessage("planId: this is not a reseller plan"),
      {},
      { setting: "planId" },
    );
  }
  if (found.plan.archivedAt !== null && sale === "new") {
    throw new AppError("plan_archived", defineMessage("the plan is archived"));
  }
  return found;
}

function exchangeMessage(reseller: ResellerRow, token: string) {
  return {
    to: reseller.contactEmail,
    locale: null,
    vendor: { id: reseller.vendorId, mode: testOrLive(reseller.mode) },
    subject: defineMessage("Your server for {reseller} is ready to be connected"),
    values: { reseller: reseller.name, token },
    lines: [
      defineMessage("Install Marquekey on your server, import the product package and send your certificate request."),
      defineMessage("Exchange token: {token}"),
      defineMessage("Keep this token on your server only: it brings your renewed certificates."),
    ],
    action: {
      label: defineMessage("Open the guide"),
      url: OWN_SERVER_GUIDE,
    },
    secrets: [token],
  };
}

export async function deliverResellerAccess(
  deps: Deps,
  tx: Tx,
  reseller: ResellerRow,
  exchangeToken: string | null,
  actor: Actor,
) {
  if (exchangeToken !== null) {
    await enqueueEmail(tx, deps, exchangeMessage(reseller, exchangeToken));
    return;
  }
  await inviteToReseller(tx, deps, {
    ...resellerScope(reseller),
    mailMode: testOrLive(reseller.mode),
    resellerId: reseller.id,
    resellerName: reseller.name,
    email: reseller.contactEmail,
    role: "reseller_admin",
    invitedBy: actor.type === "user" ? actor.id : null,
    actor,
  });
}

async function certifyAtBirth(deps: Deps, tx: Tx, reseller: ResellerRow, actor: Actor) {
  if (reseller.topology !== "tenant") {
    return reseller;
  }
  const modeRow = await modeOf(tx, scopeOf(reseller), "update");
  if (modeRow.trustMode !== "simple") {
    return reseller;
  }
  await certifyNewIssuer(deps, tx, actor, reseller, null);
  return { ...reseller, status: "active" as const };
}

export interface PlanSaleInput {
  scope: { vendorId: string; productId: string; mode: string };
  planId: string;
  name: string;
  slug: string;
  contactEmail: string;
  paidThroughAt: Date | null;
}

function newResellerValues(
  deps: Deps,
  input: PlanSaleInput,
  found: ResellerPlan,
  exchangeToken: string | null,
): NewResellerValues {
  const now = deps.now();
  return {
    id: newId("rsl_", now),
    ...input.scope,
    slug: input.slug,
    name: input.name,
    topology: resellerTopologyOf(found.plan.metadata),
    contactEmail: input.contactEmail,
    ceiling: ceilingOfPlan(found.plan, found.entitlements),
    planId: found.plan.id,
    paidThroughAt: input.paidThroughAt,
    exchangeTokenHash: exchangeToken === null ? null : hashSecret(exchangeToken),
    createdAt: now,
  };
}

function slugBaseOf(name: string) {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
  return slug.length >= 2 ? slug : "reseller";
}

async function freeSlug(tx: Tx, scope: PlanSaleInput["scope"], name: string, id: string) {
  const base = slugBaseOf(name);
  const taken = await tx
    .select({ slug: resellers.slug })
    .from(resellers)
    .where(
      and(
        eq(resellers.vendorId, scope.vendorId),
        eq(resellers.productId, scope.productId),
        eq(resellers.mode, scope.mode),
        eq(resellers.slug, base),
      ),
    );
  return taken.length === 0 ? base : `${base}-${id.slice(-8).toLowerCase()}`;
}

export async function provisionSoldReseller(
  deps: Deps,
  tx: Tx,
  input: Omit<PlanSaleInput, "slug">,
  actor: Actor,
): Promise<{ reseller: ResellerRow; exchangeToken: string | null }> {
  const found = await resellerPlanFor(tx, input.scope, input.planId, "paid");
  const exchangeToken = resellerTopologyOf(found.plan.metadata) === "server" ? newExchangeToken() : null;
  const seed = newId("rsl_", deps.now());
  const slug = await freeSlug(tx, input.scope, input.name, seed);
  const values = newResellerValues(deps, { ...input, slug }, found, exchangeToken);
  const row = await insertResellerWithin(deps, tx, values, actor, "paid");
  await recordEvent(tx, actor, {
    action: "reseller.created",
    ...resellerScope(row),
    resellerId: row.id,
    at: values.createdAt,
    data: { via: "plan", planId: found.plan.id, resellerId: row.id, topology: row.topology },
  });
  const reseller = await certifyAtBirth(deps, tx, row, actor);
  await deliverResellerAccess(deps, tx, reseller, exchangeToken, actor);
  return { reseller, exchangeToken };
}

async function modeRowOf(tx: Tx, principal: Principal, productId: string) {
  const [row] = await tx
    .select({ productId: productModes.productId })
    .from(productModes)
    .where(
      and(
        eq(productModes.vendorId, principal.vendorId),
        eq(productModes.productId, productId),
        eq(productModes.mode, principal.mode),
      ),
    );
  if (!row) {
    throw new AppError("not_found", defineMessage("product not found"));
  }
}

function ceilingRequired() {
  return new AppError("invalid_request", defineMessage("send a planId, or a topology and a ceiling"));
}

async function valuesOfCreate(
  deps: Deps,
  tx: Tx,
  principal: Principal,
  input: ResellerCreateInput,
  exchangeTokenOf: (topology: ResellerRow["topology"]) => string | null,
) {
  const scope = { vendorId: principal.vendorId, productId: input.productId, mode: principal.mode };
  const base = { slug: input.slug, name: input.name, contactEmail: input.contactEmail, paidThroughAt: null };
  if (input.planId !== undefined) {
    const found = await resellerPlanFor(tx, scope, input.planId);
    const token = exchangeTokenOf(resellerTopologyOf(found.plan.metadata));
    return { values: newResellerValues(deps, { ...base, scope, planId: input.planId }, found, token), token };
  }
  if (input.topology === undefined || input.ceiling === undefined) {
    throw ceilingRequired();
  }
  const now = deps.now();
  const token = exchangeTokenOf(input.topology);
  return {
    values: {
      id: newId("rsl_", now),
      ...scope,
      ...base,
      topology: input.topology,
      ceiling: input.ceiling,
      planId: null,
      exchangeTokenHash: token === null ? null : hashSecret(token),
      createdAt: now,
    } satisfies NewResellerValues,
    token,
  };
}

export async function createReseller(deps: Deps, principal: Principal, input: ResellerCreateInput) {
  const actor = principalActor(principal);
  const created = await deps.db
    .transaction(async (tx) => {
      await ownedProduct(tx, principal, input.productId);
      await modeRowOf(tx, principal, input.productId);
      const { values, token } = await valuesOfCreate(deps, tx, principal, input, (topology) =>
        topology === "server" ? newExchangeToken() : null,
      );
      const row = await insertResellerWithin(deps, tx, values, actor);
      await recordForPrincipal(tx, principal, {
        action: "reseller.created",
        ...resellerScope(row),
        resellerId: row.id,
        at: values.createdAt,
        data: {
          via: values.planId === null ? "manual" : "plan",
          ...(values.planId === null ? {} : { planId: values.planId }),
          resellerId: row.id,
          topology: row.topology,
        },
      });
      if (values.planId === null) {
        return { row, token };
      }
      const certified = await certifyAtBirth(deps, tx, row, actor);
      await deliverResellerAccess(deps, tx, certified, token, actor);
      return { row: certified, token };
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? slugTaken() : error;
    });
  return { ...(await viewOf(deps.db, created.row)), exchangeToken: created.token };
}

export async function requestResellerRenewal(tx: Tx, row: ResellerRow, paidThroughAt: Date, at: Date) {
  await tx
    .update(resellers)
    .set({ paidThroughAt, renewalRequestedAt: at })
    .where(and(eq(resellers.vendorId, row.vendorId), eq(resellers.id, row.id)));
}

export async function followResellerSubscription(
  tx: Tx,
  subscription: { vendorId: string; resellerId: string | null },
  facts: { status: string; paidThrough: Date | null },
  at: Date,
) {
  if (subscription.resellerId === null) {
    return;
  }
  const [row] = await tx
    .select()
    .from(resellers)
    .where(and(eq(resellers.vendorId, subscription.vendorId), eq(resellers.id, subscription.resellerId)))
    .for("update");
  if (!row) {
    return;
  }
  if (facts.status === "canceled" || facts.status === "incomplete_expired") {
    await endResellerByPlan(tx, row, at, "subscription_ended");
    return;
  }
  const isNewlyPaid =
    facts.paidThrough !== null && (row.paidThroughAt === null || facts.paidThrough > row.paidThroughAt);
  if (isNewlyPaid && facts.paidThrough !== null) {
    await requestResellerRenewal(tx, row, facts.paidThrough, at);
  }
}

export async function renewRequestedCertificates(deps: Deps) {
  const rows = await deps.db
    .select({ reseller: resellers, requestedAt: resellers.renewalRequestedAt, kid: resellerIssuers.kid })
    .from(resellers)
    .leftJoin(
      resellerIssuers,
      and(
        eq(resellerIssuers.vendorId, resellers.vendorId),
        eq(resellerIssuers.resellerId, resellers.id),
        eq(resellerIssuers.status, "active"),
      ),
    )
    .where(isNotNull(resellers.renewalRequestedAt));
  for (const { reseller, requestedAt, kid } of rows) {
    try {
      if (kid !== null) {
        await checkResellerIssuer(deps, scopeOf(reseller), reseller.id, kid, { isDue: true });
      }
      await deps.db
        .update(resellers)
        .set({ renewalRequestedAt: null })
        .where(
          and(
            eq(resellers.vendorId, reseller.vendorId),
            eq(resellers.id, reseller.id),
            eq(resellers.renewalRequestedAt, requestedAt as Date),
          ),
        );
    } catch (error) {
      deps.log("resellers.certificate_renew_failed", {
        vendorId: reseller.vendorId,
        resellerId: reseller.id,
        error: error instanceof AppError ? error.code : String(error),
      });
    }
  }
}

export async function closeEndedRenewals(deps: Deps) {
  const rows = await deps.db
    .selectDistinct({ reseller: resellers })
    .from(resellers)
    .innerJoin(
      subscriptions,
      and(
        eq(subscriptions.vendorId, resellers.vendorId),
        eq(subscriptions.mode, resellers.mode),
        eq(subscriptions.resellerId, resellers.id),
      ),
    )
    .where(
      and(
        eq(resellers.status, "ended"),
        eq(subscriptions.cancelAtPeriodEnd, false),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
      ),
    );
  for (const { reseller } of rows) {
    await cancelResellerSubscriptions(deps, reseller, SYSTEM).catch((error: unknown) => {
      deps.log("resellers.close_renewals_failed", {
        vendorId: reseller.vendorId,
        resellerId: reseller.id,
        error: error instanceof AppError ? error.code : String(error),
      });
    });
  }
}

export async function assertResellerPlanSale(
  deps: Deps,
  scope: { vendorId: string },
  input: { kind: string; instances: number; targetLicenseId?: string | undefined },
) {
  if (input.kind !== "reseller") {
    return;
  }
  if (input.targetLicenseId !== undefined) {
    throw new AppError("invalid_terms", defineMessage("a reseller plan does not apply to a license"));
  }
  if (input.instances !== 1) {
    throw new AppError("invalid_terms", defineMessage("a reseller plan is sold one at a time"));
  }
  if (!(await canSellResellerPlans(deps, scope.vendorId))) {
    throw planNotPurchasable();
  }
}

export async function canSellResellerPlans(deps: Deps, vendorId: string): Promise<boolean> {
  if ((await capabilityStatus(deps, "resellers.issuers", vendorId)) !== "enabled") {
    return false;
  }
  const limit = await capabilityLimit(deps, "resellers", vendorId);
  if (limit === null) {
    return true;
  }
  const [used] = await deps.db
    .select({ value: count() })
    .from(resellers)
    .where(and(eq(resellers.vendorId, vendorId), ne(resellers.status, "ended")));
  return (used?.value ?? 0) < limit;
}

async function assertPlanFits(tx: Tx, reseller: ResellerRow, planId: string) {
  if (reseller.status === "ended") {
    throw new AppError("reseller_inactive", defineMessage("the reseller is {status}; it issues no new licenses"), {
      status: reseller.status,
    });
  }
  const found = await resellerPlanFor(tx, reseller, planId);
  if (resellerTopologyOf(found.plan.metadata) !== reseller.topology) {
    throw new AppError(
      "invalid_request",
      defineMessage("planId: this plan is for another topology"),
      {},
      { setting: "planId" },
    );
  }
  return found;
}

async function liveResellerSubscription(deps: Deps, reseller: ResellerRow) {
  const [row] = await deps.db
    .select({ subscription: subscriptions, connection: stripeConnections })
    .from(subscriptions)
    .innerJoin(
      stripeConnections,
      and(
        eq(stripeConnections.vendorId, subscriptions.vendorId),
        eq(stripeConnections.mode, subscriptions.mode),
        eq(stripeConnections.id, subscriptions.stripeConnectionId),
      ),
    )
    .where(
      and(
        eq(subscriptions.vendorId, reseller.vendorId),
        eq(subscriptions.resellerId, reseller.id),
        eq(subscriptions.kind, "reseller"),
        inArray(subscriptions.status, [...LIVE_SUBSCRIPTION_STATUSES]),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function repriceSubscription(deps: Deps, reseller: ResellerRow, planId: string, unitAmount: number | undefined) {
  const live = await liveResellerSubscription(deps, reseller);
  if (live === null) {
    return;
  }
  if (unitAmount === undefined) {
    throw new AppError(
      "invalid_request",
      defineMessage("unitAmount: this reseller pays a subscription; send the new price"),
      {},
      { setting: "unitAmount" },
    );
  }
  const client = await connectionClient(deps, live.connection);
  try {
    const subscription = await client.retrieveSubscription(live.subscription.stripeSubscriptionId);
    const item = subscription.items.data[0];
    const recurring = item?.price.recurring;
    if (!item || !recurring || item.price.currency === undefined) {
      throw new AppError("invalid_transition", defineMessage("this subscription has no price to change"));
    }
    await client.updateSubscription(
      subscription.id,
      {
        items: [
          {
            id: item.id,
            price_data: {
              currency: item.price.currency,
              unit_amount: unitAmount,
              product: item.price.product.id,
              recurring: { interval: recurring.interval, interval_count: recurring.interval_count },
            },
          },
        ],
        proration_behavior: "none",
      },
      `${reseller.id}:plan:${planId}:${crypto.randomUUID()}`,
    );
  } catch (error) {
    throw error instanceof AppError ? error : stripeFailure(error);
  }
}

export async function changeResellerPlan(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { planId: string; unitAmount?: number | undefined },
) {
  const { planId } = input;
  const before = await ownedReseller(deps.db, principal, id);
  await deps.db.transaction((tx) => assertPlanFits(tx, before, planId));
  await repriceSubscription(deps, before, planId, input.unitAmount);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const reseller = await ownedReseller(tx, principal, id, "update");
    const found = await assertPlanFits(tx, reseller, planId);
    const ceiling = ceilingOfPlan(found.plan, found.entitlements);
    const [row] = await tx
      .update(resellers)
      .set({ planId, ceiling: { ...ceiling }, renewalRequestedAt: now })
      .where(and(eq(resellers.vendorId, reseller.vendorId), eq(resellers.id, reseller.id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "reseller.updated",
      ...resellerScope(reseller),
      resellerId: reseller.id,
      at: now,
      data: { resellerId: reseller.id, changed: ["plan", "ceiling"], planId },
    });
    return viewOf(tx, row as ResellerRow);
  });
}
