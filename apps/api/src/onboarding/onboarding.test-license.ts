import { customers } from "@marquekey/db/customers";
import { licenses } from "@marquekey/db/licenses";
import { onboardingProgress } from "@marquekey/db/onboarding";
import { plans } from "@marquekey/db/plans";
import { users } from "@marquekey/db/users";
import { defineMessage } from "@marquekey/i18n";
import { addSeconds } from "@marquekey/platform/time";
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import { createCustomer } from "../customers/customers.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { ownedProduct } from "../infra/products.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { rotateLicenseKey } from "../licenses/licenses.keys.ts";
import { createLicense } from "../licenses/licenses.service.ts";
import { recordTestLicenseCreated } from "./onboarding.first-verify.ts";
import { assertTestMode } from "./onboarding.service.ts";

export const TEST_CUSTOMER_NAME = "Test customer";

const SECONDS_PER_DAY = 86_400;

async function existingTestLicense(deps: Deps, principal: Principal, productId: string): Promise<string | null> {
  const [progress] = await deps.db
    .select({ testLicenseId: onboardingProgress.testLicenseId })
    .from(onboardingProgress)
    .where(and(eq(onboardingProgress.vendorId, principal.vendorId), eq(onboardingProgress.productId, productId)));
  const scope = and(
    eq(licenses.vendorId, principal.vendorId),
    eq(licenses.productId, productId),
    eq(licenses.mode, "test"),
    eq(licenses.resellerScope, principal.resellerId ?? ""),
    ne(licenses.status, "revoked"),
  );
  if (progress?.testLicenseId) {
    const [marked] = await deps.db
      .select({ id: licenses.id })
      .from(licenses)
      .where(and(scope, eq(licenses.id, progress.testLicenseId)));
    if (marked) {
      return marked.id;
    }
  }
  const [named] = await deps.db
    .select({ id: licenses.id })
    .from(licenses)
    .innerJoin(
      customers,
      and(
        eq(customers.vendorId, licenses.vendorId),
        eq(customers.mode, licenses.mode),
        eq(customers.id, licenses.customerId),
      ),
    )
    .where(and(scope, eq(customers.name, TEST_CUSTOMER_NAME)))
    .orderBy(desc(licenses.createdAt), desc(licenses.id))
    .limit(1);
  return named?.id ?? null;
}

async function firstPlan(deps: Deps, principal: Principal, productId: string): Promise<string> {
  const [plan] = await deps.db
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, principal.vendorId),
        eq(plans.productId, productId),
        eq(plans.mode, "test"),
        eq(plans.kind, "license"),
        eq(plans.resellerScope, principal.resellerId ?? ""),
        isNull(plans.archivedAt),
      ),
    )
    .orderBy(asc(plans.isSystem), asc(plans.createdAt), asc(plans.id))
    .limit(1);
  if (!plan) {
    throw new AppError("no_active_plan", defineMessage("the product has no active plan to base a test license on"));
  }
  return plan.id;
}

async function markTestLicense(deps: Deps, principal: Principal, productId: string, licenseId: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [progress] = await tx
      .update(onboardingProgress)
      .set({ testLicenseId: licenseId })
      .where(and(eq(onboardingProgress.vendorId, principal.vendorId), eq(onboardingProgress.productId, productId)))
      .returning({ completedAt: onboardingProgress.completedAt });
    await recordTestLicenseCreated(tx, { vendorId: principal.vendorId, productId }, now, progress?.completedAt ?? null);
  });
}

export async function upsertTestLicense(deps: Deps, principal: Principal, productId: string) {
  assertTestMode(principal);
  await ownedProduct(deps.db, principal, productId);
  const existing = await existingTestLicense(deps, principal, productId);
  if (existing) {
    const rotated = await rotateLicenseKey(deps, principal, existing);
    await markTestLicense(deps, principal, productId, existing);
    return { ...rotated, isRotated: true };
  }
  const planId = await firstPlan(deps, principal, productId);
  const settings = await readVendorSettings(deps.db, principal.vendorId, [
    "onboarding.testLicenseDays",
    "onboarding.testLicenseMaxActivations",
  ]);
  const [user] = await deps.db.select({ email: users.email }).from(users).where(eq(users.id, principal.userId));
  const customer = await createCustomer(deps, principal, {
    name: TEST_CUSTOMER_NAME,
    contacts: user ? [{ email: user.email }] : [],
  });
  const created = await createLicense(deps, principal, {
    planId,
    customerId: customer.id,
    term: "fixed",
    contractEndsAt: addSeconds(deps.now(), settings["onboarding.testLicenseDays"] * SECONDS_PER_DAY).toISOString(),
    overrides: { maxActivations: settings["onboarding.testLicenseMaxActivations"] },
  });
  await markTestLicense(deps, principal, productId, created.license.id);
  return { ...created, isRotated: false };
}
