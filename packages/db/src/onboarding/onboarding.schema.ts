import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import { isOneOf, productRef, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { memberships } from "../members/members.schema.ts";
import { products } from "../products/products.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const ONBOARDING_STEPS = ["product", "catalog", "plans", "sales", "payments"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_POSITIONS = [...ONBOARDING_STEPS, "done"] as const;
export type OnboardingPosition = (typeof ONBOARDING_POSITIONS)[number];

export const onboardingProgress = pgTable(
  "onboarding_progress",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: text("product_id"),
    userId: text("user_id").notNull(),
    step: text("step", { enum: ONBOARDING_POSITIONS }).notNull().default("product"),
    skipped: text("skipped", { enum: ONBOARDING_STEPS }).array().notNull().default(sql`'{}'::text[]`),
    template: text("template"),
    testLicenseId: text("test_license_id"),
    startedAt: tstz("started_at").notNull().defaultNow(),
    completedAt: tstz("completed_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.userId], [memberships.vendorId, memberships.userId]).onDelete("cascade"),
    unique("onboarding_progress_vendor_product").on(t.vendorId, t.productId).nullsNotDistinct(),
    isOneOf(t.step, ONBOARDING_POSITIONS),
    check("onboarding_progress_product_after_first_step", sql`${t.step} = 'product' or ${t.productId} is not null`),
    check("onboarding_progress_completed_when_done", sql`(${t.step} = 'done') = (${t.completedAt} is not null)`),
    index("onboarding_progress_vendor_user").on(t.vendorId, t.userId),
  ],
);

export const FIRST_VERIFY_SOURCES = ["cloud", "selfhosted"] as const;
export type FirstVerifySource = (typeof FIRST_VERIFY_SOURCES)[number];

export const firstVerifyMetrics = pgTable(
  "first_verify_metrics",
  {
    vendorId: vendorRef(),
    productId: productRef(),
    source: text("source", { enum: FIRST_VERIFY_SOURCES }).notNull(),
    originAt: tstz("origin_at").notNull(),
    wizardCompletedAt: tstz("wizard_completed_at"),
    testLicenseCreatedAt: tstz("test_license_created_at"),
    firstActivationAt: tstz("first_activation_at"),
    firstTestCheckoutAt: tstz("first_test_checkout_at"),
    elapsedSeconds: integer("elapsed_seconds"),
  },
  (t) => [
    primaryKey({ name: "first_verify_metrics_pk", columns: [t.vendorId, t.productId] }),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    isOneOf(t.source, FIRST_VERIFY_SOURCES),
    check(
      "first_verify_metrics_elapsed_with_activation",
      sql`(${t.firstActivationAt} is null) = (${t.elapsedSeconds} is null)`,
    ),
    check("first_verify_metrics_elapsed_not_negative", sql`${t.elapsedSeconds} is null or ${t.elapsedSeconds} >= 0`),
  ],
);
