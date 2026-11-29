import type { Db, Tx } from "@marquekey/db";
import { brandDomains } from "@marquekey/db/brands";
import { memberships } from "@marquekey/db/members";
import { productHosts } from "@marquekey/db/product-hosts";
import { products } from "@marquekey/db/products";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, inArray, isNull, ne } from "drizzle-orm";
import { AppError } from "../infra/errors.ts";
import { instanceSetting } from "../infra/settings.ts";
import { countActiveLicenses } from "./cloud-plans.active.ts";
import { type AppliedPlan, appliedPlanOf } from "./cloud-plans.service.ts";

type PlanLimit = "products" | "users" | "domains" | "activeLicenses";

export type PlanScope =
  | { vendorId: string; limit: "products" | "domains" }
  | { vendorId: string; limit: "users"; exceptUserId: string };

const MAX_OF: Record<Exclude<PlanLimit, "activeLicenses">, keyof AppliedPlan> = {
  products: "maxProducts",
  users: "maxUsers",
  domains: "maxDomains",
};

function limitReached(limit: PlanLimit, max: number) {
  return new AppError(
    "plan_limit_reached",
    defineMessage("the plan of this vendor allows {max} for {limit}"),
    { max, limit },
    { limit, max },
  );
}

async function usageOf(tx: Db | Tx, scope: PlanScope): Promise<number> {
  if (scope.limit === "products") {
    const [row] = await tx
      .select({ total: count() })
      .from(products)
      .where(and(eq(products.vendorId, scope.vendorId), isNull(products.archivedAt)));
    return row?.total ?? 0;
  }
  if (scope.limit === "users") {
    const [row] = await tx
      .select({ total: count() })
      .from(memberships)
      .where(and(eq(memberships.vendorId, scope.vendorId), ne(memberships.userId, scope.exceptUserId)));
    return row?.total ?? 0;
  }
  const [hosts] = await tx
    .select({ total: count() })
    .from(productHosts)
    .where(
      and(eq(productHosts.vendorId, scope.vendorId), eq(productHosts.source, "txt"), isNull(productHosts.retiredAt)),
    );
  const [sites] = await tx
    .select({ total: count() })
    .from(brandDomains)
    .where(and(eq(brandDomains.vendorId, scope.vendorId), inArray(brandDomains.purpose, ["store", "portal"])));
  return (hosts?.total ?? 0) + (sites?.total ?? 0);
}

export async function planUsageOf(db: Db | Tx, vendorId: string, now: Date) {
  const active = await countActiveLicenses(db, vendorId, now);
  return {
    activeLicenses: active.total,
    products: await usageOf(db, { vendorId, limit: "products" }),
    users: await usageOf(db, { vendorId, limit: "users", exceptUserId: "" }),
    domains: await usageOf(db, { vendorId, limit: "domains" }),
  };
}

export async function isPlanEnforced(db: Db | Tx): Promise<boolean> {
  return instanceSetting(db, "cloud.plans.enforced");
}

export async function assertWithinPlan(tx: Tx, scope: PlanScope, now: Date): Promise<void> {
  if (!(await isPlanEnforced(tx))) {
    return;
  }
  await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, scope.vendorId)).for("no key update");
  const plan = await appliedPlanOf(tx, scope.vendorId, now);
  const max = plan ? Number(plan[MAX_OF[scope.limit]]) : 0;
  if ((await usageOf(tx, scope)) >= max) {
    throw limitReached(scope.limit, max);
  }
}

export async function assertCustomDomainAllowed(tx: Tx, vendorId: string, now: Date): Promise<void> {
  if (!(await isPlanEnforced(tx))) {
    return;
  }
  if (!(await appliedPlanOf(tx, vendorId, now))?.customDomains) {
    throw new AppError("custom_domains_not_in_plan", defineMessage("the plan of this vendor has no custom domains"));
  }
  await assertWithinPlan(tx, { vendorId, limit: "domains" }, now);
}

export interface LiveLicensesBlock {
  blockedAt: Date;
  maxActiveLicenses: number;
}

export async function newLiveLicensesBlockOf(
  db: Db | Tx,
  vendorId: string,
  now: Date,
): Promise<LiveLicensesBlock | null> {
  if (!(await isPlanEnforced(db))) {
    return null;
  }
  const plan = await appliedPlanOf(db, vendorId, now);
  if (!plan?.overLimitSince) {
    return null;
  }
  const [vendor] = await db.select({ status: vendors.status }).from(vendors).where(eq(vendors.id, vendorId));
  if (vendor?.status === "restricted") {
    return { blockedAt: plan.overLimitSince, maxActiveLicenses: plan.maxActiveLicenses };
  }
  const graceDays = await instanceSetting(db, "cloud.overLimit.graceDays");
  const blockedAt = addDays(plan.overLimitSince, graceDays);
  return blockedAt <= now ? { blockedAt, maxActiveLicenses: plan.maxActiveLicenses } : null;
}

export async function assertNewLiveLicensesAllowed(
  db: Db | Tx,
  scope: { vendorId: string; mode: string },
  now: Date,
): Promise<void> {
  if (scope.mode !== "live") {
    return;
  }
  const block = await newLiveLicensesBlockOf(db, scope.vendorId, now);
  if (block !== null) {
    throw limitReached("activeLicenses", block.maxActiveLicenses);
  }
}
