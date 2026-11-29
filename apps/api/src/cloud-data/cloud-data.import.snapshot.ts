import type { Db } from "@marquekey/db";
import { productFeatures } from "@marquekey/db/catalog";
import { dataImports } from "@marquekey/db/cloud-data";
import { type contacts, customers } from "@marquekey/db/customers";
import { licenseKeys } from "@marquekey/db/licenses";
import type { LicenseTerm } from "@marquekey/db/plans";
import { plans } from "@marquekey/db/plans";
import { products } from "@marquekey/db/products";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import { createFeature } from "../catalog/catalog.features.ts";
import { assertNewLiveLicensesAllowed } from "../cloud-plans/cloud-plans.limits.ts";
import { insertImportedCustomers } from "../customers/customers.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import { commercialTermsFor } from "../license-commercial/license-commercial.service.ts";
import { insertImportedKey } from "../licenses/licenses.keys.ts";
import { insertLicense, planForLicense, saveOverrides } from "../licenses/licenses.service.ts";
import { checkLicenseTerms, mergeOverrides, NO_OVERRIDES } from "../licenses/licenses.terms.ts";
import { createPlan } from "../plans/plans.service.ts";
import { assertProductAccepts, createProduct } from "../products/products.service.ts";
import { resellerProductOf } from "../resellers/resellers.service.ts";
import { dataFiles, discardFile } from "./cloud-data.files.ts";
import { emptyReport, type ImportBlocker, type ImportReport, importInvalid } from "./cloud-data.import.report.ts";
import { type ImportRow, importKey, importView, snapshotKey } from "./cloud-data.service.ts";

const BATCH = 500;
const MAX_REPORTED_ISSUES = 100;
const TARGET = "target";

interface SnapshotProduct {
  ref: string;
  slug: string;
  name: string;
}

interface SnapshotPlan {
  productRef: string;
  slug: string;
  name: string;
  maxActivations: number;
  perpetual: boolean;
  features: string[];
}

export interface SnapshotCustomer {
  key: string;
  externalRef: string | null;
  name: string;
  contacts: { email: string; name: string | null }[];
}

export interface SnapshotLicense {
  line: number | null;
  ref: string | null;
  productRef: string;
  planSlug: string;
  customerKey: string;
  status: "active" | "suspended" | "revoked";
  expiresAt: string | null;
  keyHash: string | null;
  maxActivations: number | null;
  featuresAdd: string[];
}

export interface Snapshot {
  v: 1;
  source: "csv" | "keygen";
  targetProductId: string | null;
  products: SnapshotProduct[];
  features: { productRef: string; key: string }[];
  plans: SnapshotPlan[];
  customers: SnapshotCustomer[];
  licenses: SnapshotLicense[];
  warnings: Record<string, number>;
}

export interface Draft {
  snapshot: Snapshot;
  issues: ImportBlocker[];
}

type Counter = { created: number; skipped: number };
export type Counts = Record<"products" | "features" | "plans" | "customers" | "contacts" | "licenses", Counter>;

function newCounts(): Counts {
  const counter = () => ({ created: 0, skipped: 0 });
  return {
    products: counter(),
    features: counter(),
    plans: counter(),
    customers: counter(),
    contacts: counter(),
    licenses: counter(),
  };
}

export function rowIssue(
  table: string,
  detail: string,
  where: { line?: number | null | undefined; ref?: string | undefined; field?: string | undefined } = {},
): ImportBlocker {
  return {
    code: "row_invalid",
    table,
    detail,
    ...(where.line ? { line: where.line } : {}),
    ...(where.ref ? { ref: where.ref } : {}),
    ...(where.field ? { field: where.field } : {}),
  };
}

function chunks<T>(items: readonly T[], size = BATCH): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(items.slice(start, start + size));
  }
  return out;
}

function planKey(productId: string, slug: string) {
  return `${productId}/${slug}`;
}

async function resolveProducts(deps: Deps, tx: Tx, principal: Principal, snapshot: Snapshot, counts: Counts) {
  const ids = new Map<string, string>();
  if (snapshot.targetProductId) {
    ids.set(TARGET, snapshot.targetProductId);
  }
  for (const product of snapshot.products) {
    const [existing] = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.vendorId, principal.vendorId), eq(products.slug, product.slug)));
    if (existing) {
      ids.set(product.ref, existing.id);
      counts.products.skipped += 1;
      continue;
    }
    const created = await createProduct({ ...deps, db: tx }, principal, { slug: product.slug, name: product.name });
    ids.set(product.ref, created.id);
    counts.products.created += 1;
  }
  return ids;
}

async function createFeatures(
  deps: Deps,
  tx: Tx,
  principal: Principal,
  snapshot: Snapshot,
  ids: Map<string, string>,
  counts: Counts,
) {
  for (const feature of snapshot.features) {
    const productId = ids.get(feature.productRef) as string;
    const [existing] = await tx
      .select({ key: productFeatures.key })
      .from(productFeatures)
      .where(
        and(
          eq(productFeatures.vendorId, principal.vendorId),
          eq(productFeatures.productId, productId),
          eq(productFeatures.key, feature.key),
        ),
      );
    if (existing) {
      counts.features.skipped += 1;
      continue;
    }
    await createFeature({ ...deps, db: tx }, principal, productId, { code: feature.key });
    counts.features.created += 1;
  }
}

async function plansOfProduct(tx: Db | Tx, principal: Principal, productId: string) {
  const rows = await tx
    .select({ id: plans.id, slug: plans.slug })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, principal.vendorId),
        eq(plans.productId, productId),
        eq(plans.mode, principal.mode),
        resellerMatches(plans.resellerId, principal),
        isNull(plans.archivedAt),
      ),
    );
  return new Map(rows.map((row) => [row.slug, row.id]));
}

async function createPlans(
  deps: Deps,
  tx: Tx,
  principal: Principal,
  snapshot: Snapshot,
  ids: Map<string, string>,
  counts: Counts,
) {
  const planIds = new Map<string, string>();
  const seen = new Set<string>();
  for (const productId of new Set(ids.values())) {
    if (seen.has(productId)) {
      continue;
    }
    seen.add(productId);
    for (const [slug, id] of await plansOfProduct(tx, principal, productId)) {
      planIds.set(planKey(productId, slug), id);
    }
  }
  for (const plan of snapshot.plans) {
    const productId = ids.get(plan.productRef) as string;
    if (planIds.has(planKey(productId, plan.slug))) {
      counts.plans.skipped += 1;
      continue;
    }
    const created = await createPlan({ ...deps, db: tx }, principal, productId, {
      slug: plan.slug,
      name: plan.name,
      features: plan.features,
      maxActivations: plan.maxActivations,
      termDefault: plan.perpetual ? "perpetual" : "fixed",
    });
    planIds.set(planKey(productId, plan.slug), created.id);
    counts.plans.created += 1;
  }
  return planIds;
}

async function createCustomers(tx: Tx, principal: Principal, snapshot: Snapshot, at: Date, counts: Counts) {
  const ids = new Map<string, string>();
  const refs = snapshot.customers.flatMap((customer) => (customer.externalRef ? [customer.externalRef] : []));
  const known = new Map<string, string>();
  for (const batch of chunks(refs)) {
    const rows = await tx
      .select({ id: customers.id, externalRef: customers.externalRef })
      .from(customers)
      .where(
        and(
          eq(customers.vendorId, principal.vendorId),
          eq(customers.mode, principal.mode),
          resellerMatches(customers.resellerId, principal),
          inArray(customers.externalRef, batch),
        ),
      );
    for (const row of rows) {
      known.set(row.externalRef as string, row.id);
    }
  }
  const maxContacts = (await readSettings(tx, ["customers.maxContacts"]))["customers.maxContacts"];
  const locale = (await readVendorSettings(tx, principal.vendorId, ["locales.default"]))["locales.default"];
  const resellerProductId = await resellerProductOf(tx, principal);
  const customerRows: (typeof customers.$inferInsert)[] = [];
  const contactRows: (typeof contacts.$inferInsert)[] = [];
  for (const customer of snapshot.customers) {
    const existing = customer.externalRef ? known.get(customer.externalRef) : undefined;
    if (existing) {
      ids.set(customer.key, existing);
      counts.customers.skipped += 1;
      continue;
    }
    if (customer.contacts.length > maxContacts) {
      throw new AppError("invalid_request", defineMessage("a customer has at most {max} contacts"), {
        max: maxContacts,
      });
    }
    const id = newId("cus_", at);
    ids.set(customer.key, id);
    customerRows.push({
      id,
      vendorId: principal.vendorId,
      mode: principal.mode,
      resellerId: principal.resellerId,
      resellerProductId,
      name: customer.name,
      externalRef: customer.externalRef,
      creatorApiKeyId: principal.apiKey?.id ?? null,
      createdAt: at,
      updatedAt: at,
    });
    counts.customers.created += 1;
    customer.contacts.forEach((contact, index) => {
      contactRows.push({
        id: newId("con_", at),
        vendorId: principal.vendorId,
        mode: principal.mode,
        customerId: id,
        email: contact.email,
        name: contact.name,
        locale,
        portalRole: index === 0 ? "manager" : "viewer",
        createdAt: at,
      });
      counts.contacts.created += 1;
    });
  }
  await insertImportedCustomers(tx, { customers: customerRows, contacts: contactRows });
  return ids;
}

async function existingKeyHashes(tx: Tx, vendorId: string, hashes: readonly string[]) {
  const found = new Set<string>();
  for (const batch of chunks(hashes)) {
    const rows = await tx
      .select({ keyHash: licenseKeys.keyHash })
      .from(licenseKeys)
      .where(and(eq(licenseKeys.vendorId, vendorId), inArray(licenseKeys.keyHash, batch)));
    for (const row of rows) {
      found.add(row.keyHash);
    }
  }
  return found;
}

async function applySnapshot(deps: Deps, tx: Tx, principal: Principal, snapshot: Snapshot, at: Date): Promise<Counts> {
  const counts = newCounts();
  const productIds = await resolveProducts(deps, tx, principal, snapshot, counts);
  await createFeatures(deps, tx, principal, snapshot, productIds, counts);
  const planIds = await createPlans(deps, tx, principal, snapshot, productIds, counts);
  const customerIds = await createCustomers(tx, principal, snapshot, at, counts);
  const present = await existingKeyHashes(
    tx,
    principal.vendorId,
    snapshot.licenses.flatMap((license) => (license.keyHash ? [license.keyHash] : [])),
  );
  const commercial = new Map<string, Awaited<ReturnType<typeof commercialTermsFor>>>();
  const accepted = new Set<string>();
  const checked = new Set<string>();
  const loaded = new Map<string, Awaited<ReturnType<typeof planForLicense>>>();
  const knownPlans = new Map<string, Map<string, string>>();
  const pending = snapshot.licenses.filter((license) => !(license.keyHash && present.has(license.keyHash)));
  counts.licenses.skipped = snapshot.licenses.length - pending.length;
  if (pending.length > 0) {
    await assertNewLiveLicensesAllowed(tx, principal, at);
  }
  for (const license of pending) {
    const productId = productIds.get(license.productRef) as string;
    const scope = { vendorId: principal.vendorId, productId, mode: principal.mode };
    if (!accepted.has(productId)) {
      await assertProductAccepts(tx, scope);
      accepted.add(productId);
      commercial.set(productId, await commercialTermsFor(tx, scope, { channel: "sales" }));
      knownPlans.set(productId, await plansOfProduct(tx, principal, productId));
    }
    const planId =
      planIds.get(planKey(productId, license.planSlug)) ?? knownPlans.get(productId)?.get(license.planSlug);
    if (!planId) {
      throw new AppError("unknown_plan", defineMessage("the plan does not exist"));
    }
    let terms = loaded.get(planId);
    if (!terms) {
      terms = await planForLicense(tx, principal, planId);
      loaded.set(planId, terms);
    }
    const overrides = mergeOverrides(NO_OVERRIDES, {
      featuresAdd: license.featuresAdd,
      ...(license.maxActivations !== null && license.maxActivations !== terms.plan.maxActivations
        ? { maxActivations: license.maxActivations }
        : {}),
    });
    const signature = `${planId}:${JSON.stringify(overrides)}`;
    if (!checked.has(signature)) {
      await checkLicenseTerms(tx, scope, {
        plan: terms.plan,
        entitlements: terms.entitlements,
        overrides,
        addonLimits: {},
        metadata: null,
      });
      checked.add(signature);
    }
    const id = newId("lic_", at);
    const term: LicenseTerm = license.expiresAt === null ? "perpetual" : "fixed";
    const row = await insertLicense(
      tx,
      {
        id,
        ...scope,
        resellerId: principal.resellerId,
        customerId: customerIds.get(license.customerKey) as string,
        planId,
        status: license.status,
        suspensionReason: license.status === "suspended" ? "manual" : null,
        term,
        contractEndsAt: license.expiresAt === null ? null : new Date(license.expiresAt),
        metadata: null,
      },
      commercial.get(productId) as Awaited<ReturnType<typeof commercialTermsFor>>,
      at,
    );
    if (license.keyHash) {
      await insertImportedKey(tx, row, license.keyHash, at);
    }
    await saveOverrides(tx, row, overrides, at);
    counts.licenses.created += 1;
  }
  return counts;
}

class DryRun extends Error {
  readonly counts: Counts;

  constructor(counts: Counts) {
    super("dry run");
    this.counts = counts;
  }
}

function failure(error: unknown): ImportBlocker {
  if (error instanceof AppError) {
    return { code: "apply_failed", detail: error.code };
  }
  if (isUniqueViolation(error)) {
    return { code: "key_in_use" };
  }
  throw error;
}

async function precheck(deps: Deps, principal: Principal, snapshot: Snapshot): Promise<ImportBlocker[]> {
  const issues: ImportBlocker[] = [];
  for (const product of snapshot.products) {
    const [existing] = await deps.db
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.vendorId, principal.vendorId), eq(products.slug, product.slug)));
    if (!existing && principal.mode !== "test") {
      issues.push({ code: "product_missing", table: "products", ref: product.ref });
    }
  }
  if (snapshot.targetProductId) {
    const known = await plansOfProduct(deps.db, principal, snapshot.targetProductId);
    const features = new Set(
      (
        await deps.db
          .select({ key: productFeatures.key })
          .from(productFeatures)
          .where(
            and(
              eq(productFeatures.vendorId, principal.vendorId),
              eq(productFeatures.productId, snapshot.targetProductId),
              isNull(productFeatures.archivedAt),
            ),
          )
      ).map((row) => row.key),
    );
    for (const license of snapshot.licenses) {
      if (!known.has(license.planSlug)) {
        issues.push(rowIssue("licenses", "unknown_plan", { line: license.line, field: "plan" }));
      }
      if (license.featuresAdd.some((key) => !features.has(key))) {
        issues.push(rowIssue("licenses", "unknown_feature", { line: license.line, field: "features_add" }));
      }
    }
  }
  return issues;
}

export async function validateSnapshot(
  deps: Deps,
  principal: Principal,
  draft: Draft,
  at: Date,
): Promise<{ report: ImportReport; counts: Counts | null }> {
  const report = emptyReport();
  const blockers = [...draft.issues, ...(await precheck(deps, principal, draft.snapshot))];
  if (draft.snapshot.warnings && Object.keys(draft.snapshot.warnings).length > 0) {
    report.warnings = draft.snapshot.warnings;
  }
  let counts: Counts | null = null;
  if (blockers.length === 0) {
    try {
      await deps.db.transaction(async (tx) => {
        throw new DryRun(await applySnapshot(deps, tx, principal, draft.snapshot, at));
      });
    } catch (error) {
      if (error instanceof DryRun) {
        counts = error.counts;
      } else {
        blockers.push(failure(error));
      }
    }
  }
  if (counts) {
    for (const [table, counter] of Object.entries(counts)) {
      report.tables[table] = { rows: counter.created, skipped: counter.skipped };
    }
  }
  report.blockers = blockers.slice(0, MAX_REPORTED_ISSUES);
  if (blockers.length > MAX_REPORTED_ISSUES) {
    report.blockers.push({ code: "more_issues", rows: blockers.length - MAX_REPORTED_ISSUES });
  }
  return { report, counts };
}

function snapshotAad(importId: string) {
  return `data_imports.snapshot:${importId}`;
}

export async function saveSnapshot(deps: Deps, vendorId: string, importId: string, snapshot: Snapshot) {
  const sealed = await deps.secrets.seal(deps.db, { vendorId }, JSON.stringify(snapshot), snapshotAad(importId));
  await (await dataFiles(deps)).putBytes(snapshotKey(vendorId, importId), new TextEncoder().encode(sealed));
}

async function readSnapshot(deps: Deps, vendorId: string, importId: string): Promise<Snapshot | null> {
  const bytes = await (await dataFiles(deps)).readBytes(snapshotKey(vendorId, importId));
  if (!bytes) {
    return null;
  }
  try {
    const sealed = new TextDecoder().decode(bytes);
    return JSON.parse(await deps.secrets.open(deps.db, { vendorId }, sealed, snapshotAad(importId))) as Snapshot;
  } catch {
    return null;
  }
}

export async function dropSnapshot(deps: Deps, vendorId: string, importId: string) {
  await discardFile(deps, snapshotKey(vendorId, importId));
  await discardFile(deps, importKey(vendorId, importId));
}

export async function lockReadyImport(tx: Tx, vendorId: string, id: string) {
  const [locked] = await tx
    .select({ status: dataImports.status })
    .from(dataImports)
    .where(and(eq(dataImports.vendorId, vendorId), eq(dataImports.id, id)))
    .for("update");
  if (locked?.status !== "ready") {
    throw importInvalid(id, { ...emptyReport(), blockers: [{ code: "unreadable", detail: "not_ready" }] });
  }
}

export async function applyTabularImport(deps: Deps, principal: Principal, row: ImportRow) {
  if (row.scope !== principal.mode) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("this import was checked in {mode} mode; apply it in that mode"),
      { mode: row.scope },
      { mode: row.scope },
    );
  }
  const snapshot = await readSnapshot(deps, principal.vendorId, row.id);
  if (!snapshot) {
    throw importInvalid(row.id, { ...emptyReport(), blockers: [{ code: "unreadable" }] });
  }
  const at = deps.now();
  const applied = await validateSnapshot(deps, principal, { snapshot, issues: [] }, at);
  if (applied.report.blockers.length > 0) {
    throw importInvalid(row.id, applied.report);
  }
  const updated = await deps.db
    .transaction(async (tx) => {
      await tx.select({ id: vendors.id }).from(vendors).where(eq(vendors.id, principal.vendorId)).for("update");
      await lockReadyImport(tx, principal.vendorId, row.id);
      const counts = await applySnapshot(deps, tx, principal, snapshot, at);
      const rows = Object.values(counts).reduce((sum, counter) => sum + counter.created, 0);
      const report = { ...applied.report, appliedRows: rows };
      const [stored] = await tx
        .update(dataImports)
        .set({ status: "applied", report: report as unknown as Record<string, unknown> })
        .where(and(eq(dataImports.vendorId, principal.vendorId), eq(dataImports.id, row.id)))
        .returning();
      await recordEvent(tx, principalActor(principal), {
        action: "data.import_applied",
        vendorId: principal.vendorId,
        at,
        data: { importId: row.id, source: row.source, rows },
      });
      return stored as ImportRow;
    })
    .catch((error: unknown) => {
      throw error instanceof AppError || !isUniqueViolation(error)
        ? error
        : importInvalid(row.id, { ...emptyReport(), blockers: [{ code: "key_in_use" }] });
    });
  await dropSnapshot(deps, principal.vendorId, row.id);
  return importView(updated);
}
