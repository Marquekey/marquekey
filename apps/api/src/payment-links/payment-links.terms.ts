import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { INTERVAL_MONTHS, type Interval } from "@marquekey/db/store-settings";
import { addDays, monthsBefore } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { commercialTermsFor } from "../license-commercial/license-commercial.service.ts";
import { assertContractKept, type PaymentSuspension, type StoreLicenseTerms } from "../licenses/licenses.store.ts";
import { renewalMarginDays } from "../prices/prices.scope.ts";

export const LINK_TERMS = ["subscription", "fixed", "perpetual"] as const;
export type LinkTerm = (typeof LINK_TERMS)[number];

export interface LinkQuote {
  planId: string;
  licenseId: string | null;
  term: LinkTerm;
  interval: Interval | null;
  featuresAdd: string[];
  limits: Record<string, number>;
  maxActivations: number | null;
  amount: number;
  currency: string;
  supportLevel: string;
  description: string | null;
}

export interface LinkOrderTerms {
  request: { instances: 1; paymentLinkId: string };
  planId: string;
  quote: {
    kind: "subscription" | "perpetual";
    amount: number;
    unitAmount: number;
    supportAmount: 0;
    months: number;
    currency: string;
  };
  checkout: {
    expiresAt: string;
    successUrl: string;
    cancelUrl: string;
    licenseItem: string;
    supportItem: null;
  };
  link: LinkQuote & { id: string };
  duplicate?: { refundId: string | null };
}

function addMonths(at: Date, months: number): Date {
  return monthsBefore(at, -months);
}

export function monthsOfQuote(quote: Pick<LinkQuote, "interval">): number {
  return quote.interval === null ? 0 : INTERVAL_MONTHS[quote.interval];
}

export function linkTermsOf(order: { terms: Record<string, unknown> }): LinkOrderTerms {
  return order.terms as unknown as LinkOrderTerms;
}

async function contractBase(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string },
  at: Date,
  id: string,
) {
  const [license] = await tx
    .select({ contractEndsAt: licenses.contractEndsAt })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        eq(licenses.id, id),
      ),
    );
  const ends = license?.contractEndsAt ?? null;
  return ends !== null && ends > at ? ends : at;
}

export async function assertLinkKeepsContract(
  tx: Tx,
  scope: { vendorId: string; productId: string; mode: string },
  quote: Pick<LinkQuote, "licenseId" | "term" | "interval">,
  at: Date,
) {
  if (quote.licenseId === null || quote.term !== "subscription") {
    return;
  }
  const [license] = await tx
    .select({ term: licenses.term, contractEndsAt: licenses.contractEndsAt })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        eq(licenses.id, quote.licenseId),
      ),
    );
  if (!license) {
    return;
  }
  const paidThroughAt = addMonths(at, monthsOfQuote(quote));
  assertContractKept(license, addDays(paidThroughAt, await renewalMarginDays(tx, scope)));
}

export interface LinkTermsContext {
  at: Date;
  paidThroughAt: Date | null;
  marginDays: () => Promise<number>;
  suspension: PaymentSuspension | null;
}

export async function linkLicenseTerms(
  tx: Tx,
  order: {
    vendorId: string;
    productId: string;
    mode: string;
    amount: number;
    currency: string;
    terms: Record<string, unknown>;
  },
  context: LinkTermsContext,
): Promise<StoreLicenseTerms> {
  const quote = linkTermsOf(order).link;
  const scope = { vendorId: order.vendorId, productId: order.productId, mode: order.mode };
  const [plan] = await tx
    .select({ maxActivations: plans.maxActivations })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, scope.vendorId),
        eq(plans.productId, scope.productId),
        eq(plans.mode, scope.mode),
        eq(plans.id, quote.planId),
      ),
    );
  const months = monthsOfQuote(quote);
  let paidThroughAt: Date | null = null;
  let contractEndsAt: Date | null = null;
  if (quote.term === "subscription") {
    paidThroughAt = context.paidThroughAt ?? addMonths(context.at, months);
    contractEndsAt = addDays(paidThroughAt, await context.marginDays());
  }
  if (quote.term === "fixed") {
    const base = quote.licenseId === null ? context.at : await contractBase(tx, scope, context.at, quote.licenseId);
    contractEndsAt = addMonths(base, months);
  }
  const commercial = await commercialTermsFor(
    tx,
    scope,
    { channel: "sales" },
    {
      supportLevel: quote.supportLevel,
      priceAmount: order.amount,
      currency: order.currency,
      interval: quote.term === "perpetual" ? null : quote.interval,
      supportAmount: 0,
    },
  );
  return {
    planId: quote.planId,
    term: quote.term,
    featuresAdd: quote.featuresAdd,
    limits: quote.limits,
    maxActivations: quote.maxActivations ?? plan?.maxActivations ?? 1,
    paidThroughAt,
    contractEndsAt,
    suspension: context.suspension,
    commercial,
  };
}
