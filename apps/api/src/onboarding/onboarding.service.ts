import type { Db, Tx } from "@marquekey/db";
import {
  ONBOARDING_POSITIONS,
  ONBOARDING_STEPS,
  type OnboardingPosition,
  type OnboardingStep,
  onboardingProgress,
} from "@marquekey/db/onboarding";
import { plans } from "@marquekey/db/plans";
import { productModes, products } from "@marquekey/db/products";
import { prices } from "@marquekey/db/store-pricing";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, desc, eq, isNull, like } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { type CatalogFile, importCatalog } from "../catalog/catalog.import.ts";
import { activeCatalog } from "../catalog/catalog.terms.ts";
import { assertLiveWrite, assertProductWrite } from "../infra/authz.ts";
import { actorOf, type Deps, type Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { resellerMatches } from "../infra/scope.ts";
import type { ProductPermission } from "../permissions/permissions.service.ts";
import { createPlan, updatePlan } from "../plans/plans.service.ts";
import { createPrice, updatePrice } from "../prices/prices.service.ts";
import { applyProductUpdate, createProduct } from "../products/products.service.ts";
import { applySaleMode } from "../store-settings/store-settings.service.ts";
import { catalogOf, DEFAULT_TEMPLATE, templateOf } from "./onboarding.templates.ts";

export const DEFAULT_PRODUCT = { name: "My product", slug: "my-product" } as const;
export const DEFAULT_PLAN = { name: "Pro", slug: "pro" } as const;

type Row = typeof onboardingProgress.$inferSelect;

export interface CatalogItemInput {
  code: string;
  label?: string | undefined;
  unit?: string | undefined;
}

export interface PlanStepInput {
  slug: string;
  name: string;
  features?: string[] | undefined;
  limits?: Record<string, number> | undefined;
  maxActivations?: number | undefined;
  documentSeconds?: number | undefined;
  graceSeconds?: number | undefined;
  monthlyAmount?: number | undefined;
}

export interface StepInput {
  name?: string | undefined;
  slug?: string | undefined;
  template?: string | undefined;
  features?: CatalogItemInput[] | undefined;
  limits?: CatalogItemInput[] | undefined;
  plans?: PlanStepInput[] | undefined;
  saleMode?: "sales_led" | "self_service" | "hybrid" | undefined;
  confirmStripeEmails?: boolean | undefined;
}

type SkippedSwitches = Awaited<ReturnType<typeof applySaleMode>>["skipped"];

const positionOf = (position: OnboardingPosition) => ONBOARDING_POSITIONS.indexOf(position);

function invalid(message: ReturnType<typeof defineMessage>, values: Record<string, string> = {}) {
  return new AppError("invalid_request", message, values);
}

function required<T>(value: T | undefined, field: string): T {
  if (value === undefined) {
    throw new AppError("invalid_request", defineMessage("{field}: this step needs it"), { field }, { setting: field });
  }
  return value;
}

export function assertTestMode(principal: Principal) {
  if (principal.mode !== "test") {
    throw new AppError("mode_mismatch", defineMessage("switch to test mode to set up a product"), {}, { mode: "test" });
  }
}

async function currentRow(db: Db | Tx, vendorId: string, productId?: string): Promise<Row | null> {
  const [row] = await db
    .select()
    .from(onboardingProgress)
    .where(
      and(
        eq(onboardingProgress.vendorId, vendorId),
        productId === undefined ? isNull(onboardingProgress.completedAt) : eq(onboardingProgress.productId, productId),
      ),
    )
    .orderBy(desc(onboardingProgress.startedAt), desc(onboardingProgress.id))
    .limit(1);
  return row ?? null;
}

async function progressView(db: Db | Tx, vendorId: string, row: Row | null) {
  const [found] = row?.productId
    ? await db
        .select({
          id: products.id,
          slug: products.slug,
          name: products.name,
          saleMode: products.saleMode,
          wentLiveAt: productModes.wentLiveAt,
        })
        .from(products)
        .leftJoin(
          productModes,
          and(
            eq(productModes.vendorId, products.vendorId),
            eq(productModes.productId, products.id),
            eq(productModes.mode, "live"),
          ),
        )
        .where(and(eq(products.vendorId, vendorId), eq(products.id, row.productId)))
    : [];
  const product = found && { ...found, wentLiveAt: found.wentLiveAt?.toISOString() ?? null };
  return {
    id: row?.id ?? null,
    step: row?.step ?? ("product" as OnboardingPosition),
    skipped: row?.skipped ?? [],
    template: row?.template ?? null,
    testLicenseId: row?.testLicenseId ?? null,
    product: product ?? null,
    startedAt: row?.startedAt.toISOString() ?? null,
    completedAt: row?.completedAt?.toISOString() ?? null,
    hasCompleted: await anyCompleted(db, vendorId),
  };
}

async function anyCompleted(db: Db | Tx, vendorId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: onboardingProgress.id })
    .from(onboardingProgress)
    .where(and(eq(onboardingProgress.vendorId, vendorId), eq(onboardingProgress.step, "done")))
    .limit(1);
  return row !== undefined;
}

export async function getOnboarding(deps: Pick<Deps, "db">, principal: Principal, productId?: string) {
  const row = await currentRow(deps.db, principal.vendorId, productId);
  return progressView(deps.db, principal.vendorId, row);
}

async function ensureRow(deps: Deps, principal: Principal, step: OnboardingStep): Promise<Row> {
  const existing = await currentRow(deps.db, principal.vendorId);
  if (existing) {
    return existing;
  }
  if (step !== "product") {
    throw productRequired();
  }
  await deps.db
    .insert(onboardingProgress)
    .values({
      id: newId("onb_", deps.now()),
      vendorId: principal.vendorId,
      userId: principal.userId,
      startedAt: deps.now(),
    })
    .onConflictDoNothing();
  const created = await currentRow(deps.db, principal.vendorId);
  if (!created) {
    throw productRequired();
  }
  return created;
}

async function sharedWrite<T>(
  deps: Deps,
  principal: Principal,
  productId: string,
  permission: ProductPermission,
  write: (deps: Deps) => Promise<T>,
): Promise<T> {
  return deps.db.transaction(async (tx) => {
    await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.vendorId, principal.vendorId), eq(products.id, productId)))
      .for("update");
    const [live] = await tx
      .select({ wentLiveAt: productModes.wentLiveAt })
      .from(productModes)
      .where(
        and(
          eq(productModes.vendorId, principal.vendorId),
          eq(productModes.productId, productId),
          eq(productModes.mode, "live"),
        ),
      )
      .for("key share");
    if (live?.wentLiveAt) {
      assertLiveWrite(principal, permission, "catalog_requires_live", productId);
    } else {
      assertProductWrite(principal, permission, productId);
    }
    return write({ ...deps, db: tx });
  });
}

const productRequired = () =>
  new AppError("onboarding_product_required", defineMessage("the product step is not saved yet"));

function assertReachable(row: Row, step: OnboardingStep) {
  if (positionOf(step) > positionOf(row.step)) {
    throw invalid(defineMessage("finish or skip the earlier steps before {step}"), { step });
  }
}

function requiredProduct(row: Row): string {
  if (!row.productId) {
    throw productRequired();
  }
  return row.productId;
}

async function freeSlug(db: Db | Tx, vendorId: string): Promise<string> {
  const taken = new Set(
    (
      await db
        .select({ slug: products.slug })
        .from(products)
        .where(and(eq(products.vendorId, vendorId), like(products.slug, `${DEFAULT_PRODUCT.slug}%`)))
    ).map((row) => row.slug),
  );
  let slug: string = DEFAULT_PRODUCT.slug;
  for (let n = 2; taken.has(slug); n++) {
    slug = `${DEFAULT_PRODUCT.slug}-${n}`;
  }
  return slug;
}

async function saveProduct(deps: Deps, principal: Principal, row: Row, input: StepInput | null): Promise<Row> {
  const { productId } = row;
  if (productId) {
    if (input?.name !== undefined) {
      const { name } = input;
      await sharedWrite(deps, principal, productId, "products:manage", (shared) =>
        applyProductUpdate(shared, principal, productId, { name }),
      );
    }
    return row;
  }
  const created = await createProduct(deps, principal, {
    name: input ? required(input.name, "name") : DEFAULT_PRODUCT.name,
    slug: input ? required(input.slug, "slug") : await freeSlug(deps.db, principal.vendorId),
  });
  const [updated] = await deps.db
    .update(onboardingProgress)
    .set({ productId: created.id })
    .where(and(eq(onboardingProgress.vendorId, principal.vendorId), eq(onboardingProgress.id, row.id)))
    .returning();
  return updated as Row;
}

function catalogFileOf(input: StepInput): { file: CatalogFile; template: string | null } {
  const template = input.template === undefined ? undefined : templateOf(input.template);
  if (input.template !== undefined && !template) {
    throw new AppError(
      "invalid_request",
      defineMessage("template: {template} is not a known template"),
      { template: input.template },
      { setting: "template" },
    );
  }
  const base = template ? catalogOf(template) : { v: 1, features: [], limits: [] };
  const known = new Set([...base.features, ...base.limits].map((item) => item.code));
  const labelsOf = (label: string | undefined) => (label === undefined ? {} : { en: label });
  const features = [
    ...base.features,
    ...(input.features ?? [])
      .filter((item) => !known.has(item.code))
      .map((item) => ({ code: item.code, labels: labelsOf(item.label) })),
  ];
  const limits = [
    ...base.limits,
    ...(input.limits ?? [])
      .filter((item) => !known.has(item.code))
      .map((item) => ({ code: item.code, unit: item.unit ?? null, labels: labelsOf(item.label) })),
  ];
  return { file: { ...base, features, limits }, template: template?.id ?? null };
}

async function saveCatalog(deps: Deps, principal: Principal, row: Row, input: StepInput | null): Promise<Row> {
  const productId = requiredProduct(row);
  const source = input ?? { template: DEFAULT_TEMPLATE };
  if (source.template === undefined && !source.features?.length && !source.limits?.length) {
    throw invalid(defineMessage("choose a template or add at least one feature or limit"));
  }
  const { file, template } = catalogFileOf(source);
  await sharedWrite(deps, principal, productId, "catalog:manage", (shared) =>
    importCatalog(shared, principal, productId, file, false),
  );
  if (template === null || template === row.template) {
    return row;
  }
  const [updated] = await deps.db
    .update(onboardingProgress)
    .set({ template })
    .where(and(eq(onboardingProgress.vendorId, principal.vendorId), eq(onboardingProgress.id, row.id)))
    .returning();
  return updated as Row;
}

async function hasCatalog(db: Db | Tx, vendorId: string, productId: string): Promise<boolean> {
  const catalog = await activeCatalog(db, { vendorId, productId });
  return catalog.features.size + catalog.limits.size > 0;
}

async function hasOwnPlan(db: Db | Tx, principal: Principal, productId: string): Promise<boolean> {
  const [found] = await db
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, principal.vendorId),
        resellerMatches(plans.resellerId, principal),
        eq(plans.productId, productId),
        eq(plans.mode, "test"),
        eq(plans.isSystem, false),
        isNull(plans.archivedAt),
      ),
    )
    .limit(1);
  return found !== undefined;
}

async function savePlan(deps: Deps, principal: Principal, productId: string, input: PlanStepInput) {
  const [existing] = await deps.db
    .select()
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, principal.vendorId),
        eq(plans.productId, productId),
        eq(plans.mode, principal.mode),
        resellerMatches(plans.resellerId, principal),
        eq(plans.slug, input.slug),
      ),
    );
  const terms = {
    name: input.name,
    features: input.features,
    limits: input.limits,
    maxActivations: input.maxActivations,
    documentSeconds: input.documentSeconds,
    graceSeconds: input.graceSeconds,
  };
  const plan = existing
    ? await updatePlan(deps, principal, existing.id, terms)
    : await createPlan(deps, principal, productId, { ...terms, slug: input.slug });
  if (input.monthlyAmount === undefined) {
    return;
  }
  const [price] = await deps.db
    .select({ id: prices.id })
    .from(prices)
    .where(
      and(
        eq(prices.vendorId, principal.vendorId),
        eq(prices.productId, productId),
        eq(prices.mode, principal.mode),
        eq(prices.planId, plan.id),
        isNull(prices.archivedAt),
      ),
    );
  if (price) {
    await updatePrice(deps, principal, price.id, { monthlyAmount: input.monthlyAmount });
  } else {
    await createPrice(deps, principal, productId, {
      kind: "plan",
      planId: plan.id,
      monthlyAmount: input.monthlyAmount,
    });
  }
}

async function savePlans(deps: Deps, principal: Principal, row: Row, input: StepInput | null) {
  const productId = requiredProduct(row);
  if (input === null) {
    if (await hasOwnPlan(deps.db, principal, productId)) {
      return;
    }
    const catalog = await activeCatalog(deps.db, { vendorId: principal.vendorId, productId });
    const suggested = row.template ? templateOf(row.template)?.suggestedPlan : undefined;
    await savePlan(deps, principal, productId, {
      ...DEFAULT_PLAN,
      features: [...catalog.features.keys()],
      limits: Object.fromEntries(Object.entries(suggested?.limits ?? {}).filter(([code]) => catalog.limits.has(code))),
    });
    return;
  }
  for (const plan of required(input.plans, "plans")) {
    await savePlan(deps, principal, productId, plan);
  }
}

async function saveSales(deps: Deps, principal: Principal, row: Row, input: StepInput): Promise<SkippedSwitches> {
  const productId = requiredProduct(row);
  const saleMode = required(input.saleMode, "saleMode");
  const result = await sharedWrite(deps, principal, productId, "store:manage", (shared) =>
    applySaleMode(shared, principal, productId, saleMode, input.confirmStripeEmails === true),
  );
  return result.skipped;
}

async function apply(
  deps: Deps,
  principal: Principal,
  row: Row,
  step: OnboardingStep,
  input: StepInput | null,
): Promise<{ row: Row; skippedSwitches: SkippedSwitches }> {
  if (step === "product") {
    return { row: await saveProduct(deps, principal, row, input), skippedSwitches: [] };
  }
  if (step === "catalog") {
    const productId = requiredProduct(row);
    if (input === null && (await hasCatalog(deps.db, principal.vendorId, productId))) {
      return { row, skippedSwitches: [] };
    }
    return { row: await saveCatalog(deps, principal, row, input), skippedSwitches: [] };
  }
  if (step === "plans") {
    await savePlans(deps, principal, row, input);
    return { row, skippedSwitches: [] };
  }
  if (step === "sales") {
    requiredProduct(row);
    return { row, skippedSwitches: input === null ? [] : await saveSales(deps, principal, row, input) };
  }
  requiredProduct(row);
  return { row, skippedSwitches: [] };
}

async function advance(deps: Deps, principal: Principal, row: Row, step: OnboardingStep, skip: boolean) {
  const reached = ONBOARDING_POSITIONS[positionOf(step) + 1] ?? "done";
  const next = positionOf(reached) > positionOf(row.step) ? reached : row.step;
  const skipped = skip
    ? [...new Set([...row.skipped, step])].sort((a, b) => ONBOARDING_STEPS.indexOf(a) - ONBOARDING_STEPS.indexOf(b))
    : row.skipped.filter((entry) => entry !== step);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const finishing = next === "done" && row.completedAt === null;
    const [updated] = await tx
      .update(onboardingProgress)
      .set({ step: next, skipped, ...(finishing ? { completedAt: now } : {}) })
      .where(and(eq(onboardingProgress.vendorId, principal.vendorId), eq(onboardingProgress.id, row.id)))
      .returning();
    if (finishing) {
      await recordEvent(tx, actorOf(principal), {
        action: "onboarding.completed",
        vendorId: principal.vendorId,
        at: now,
        data: { productId: row.productId, skipped },
      });
    }
    return updated as Row;
  });
}

async function run(deps: Deps, principal: Principal, step: OnboardingStep, input: StepInput | null) {
  assertTestMode(principal);
  const row = await ensureRow(deps, principal, step);
  assertReachable(row, step);
  const applied = await apply(deps, principal, row, step, input);
  const saved = await advance(deps, principal, applied.row, step, input === null);
  return {
    progress: await progressView(deps.db, principal.vendorId, saved),
    skippedSwitches: applied.skippedSwitches,
  };
}

export async function startExampleProduct(deps: Deps, principal: Principal): Promise<string> {
  assertTestMode(principal);
  const template = templateOf(DEFAULT_TEMPLATE);
  if (!template) {
    throw new Error(`the ${DEFAULT_TEMPLATE} template is missing`);
  }
  const product = await createProduct(deps, principal, {
    name: DEFAULT_PRODUCT.name,
    slug: await freeSlug(deps.db, principal.vendorId),
  });
  await importCatalog(deps, principal, product.id, catalogOf(template), false);
  const [row] = await deps.db
    .insert(onboardingProgress)
    .values({
      id: newId("onb_", deps.now()),
      vendorId: principal.vendorId,
      userId: principal.userId,
      productId: product.id,
      template: template.id,
      startedAt: deps.now(),
    })
    .returning();
  await savePlans(deps, principal, row as Row, null);
  return product.id;
}

export const saveStep = (deps: Deps, principal: Principal, step: OnboardingStep, input: StepInput) =>
  run(deps, principal, step, input);

export const skipStep = (deps: Deps, principal: Principal, step: OnboardingStep) => run(deps, principal, step, null);
