import type { Db, Tx } from "@marquekey/db";
import { activationLinks } from "@marquekey/db/activation-links";
import { customers } from "@marquekey/db/customers";
import { licenseKeys, licenseOverrides, licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, eq, exists, gt, ilike, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { principalActor, recordEvent, recordForPrincipal } from "../audit/audit.service.ts";
import { assertCapabilityEnabled } from "../capabilities/capabilities.service.ts";
import { assertNewLiveLicensesAllowed } from "../cloud-plans/cloud-plans.limits.ts";
import { contactsOf, customerForLicense } from "../customers/customers.service.ts";
import { assertFloatingFits, releaseLicenseLeases } from "../enterprise/floating-pool/floating-pool.service.ts";
import { assertResellerIssues } from "../enterprise/resellers/resellers.service.ts";
import { type Actor, type BaseDeps, type Deps, type Principal, scopeOf } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { canonicalJson } from "../infra/json.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import {
  addonLimitsOf,
  type CommercialInput,
  type CommercialTerms,
  commercialTermsFor,
  insertLicenseCommercial,
  licenseCommercialOf,
} from "../license-commercial/license-commercial.service.ts";
import { assertLicensePlan } from "../plans/plans.reseller.ts";
import {
  entitlementsOfPlan,
  ownedPlan,
  type PlanTermsInput,
  planTermsOf,
  planWithEntitlements,
} from "../plans/plans.service.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import { currentSignerTerms } from "../trust/trust.sign.ts";
import { type DocumentTerms, documentTerms, type LicenseRow } from "./licenses.documents.ts";
import { emailLicenseKey, insertCurrentKey, newLicenseKey } from "./licenses.keys.ts";
import { OPEN_CEILING } from "./licenses.limits.ts";
import {
  assertAddonLimits,
  checkLicenseTerms,
  effectiveMaxActivations,
  effectiveTerms,
  isEmptyOverrides,
  mergeOverrides,
  NO_OVERRIDES,
  type Overrides,
  type OverridesPatch,
  overridesFor,
  overridesForMany,
} from "./licenses.terms.ts";
import {
  assertNotRevoked,
  currentIssuerKid,
  currentPrefixes,
  type LicenseScope,
  licenseDeleteBlockers,
  licenseEventBase,
  licenseView,
  ownedLicense,
  visibleLicenses,
} from "./licenses.view.ts";

const LICENSES_ORDER: Keyset = { sort: licenses.createdAt, id: licenses.id, direction: "desc" };

export interface LicenseCreateInput {
  planId: string;
  customerId: string;
  term?: "fixed" | "perpetual" | undefined;
  contractEndsAt?: string | undefined;
  overrides?: OverridesPatch | undefined;
  metadata?: Record<string, unknown> | null | undefined;
  sendKey?: boolean | undefined;
  commercial?: CommercialInput | undefined;
}

export type NewLicense = Omit<typeof licenses.$inferInsert, "createdAt" | "updatedAt">;

export interface LicensePatch {
  planId?: string | undefined;
  contractEndsAt?: string | undefined;
  overrides?: OverridesPatch | undefined;
  metadata?: Record<string, unknown> | null | undefined;
}

export interface LicenseQuery extends PageRequest {
  productId?: string | undefined;
  status?: LicenseRow["status"] | undefined;
  planId?: string | undefined;
  customerId?: string | undefined;
  q?: string | undefined;
  expiringWithinDays?: number | undefined;
  overLimit?: boolean | undefined;
}

function escapeLike(text: string): string {
  return `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

export async function listLicenses(deps: BaseDeps, principal: Principal, request: LicenseQuery) {
  const window = await pageWindow(deps.db, request, "lic_");
  const like = request.q ? escapeLike(request.q) : undefined;
  const now = deps.now();
  const expiringBefore =
    request.expiringWithinDays === undefined ? undefined : addDays(now, request.expiringWithinDays);
  const rows = await deps.db
    .select({ license: licenses })
    .from(licenses)
    .where(
      and(
        visibleLicenses(principal, "read"),
        request.productId ? eq(licenses.productId, request.productId) : undefined,
        request.status ? eq(licenses.status, request.status) : undefined,
        request.planId ? eq(licenses.planId, request.planId) : undefined,
        request.customerId ? eq(licenses.customerId, request.customerId) : undefined,
        request.overLimit === true ? isNotNull(licenses.overLimitSince) : undefined,
        request.overLimit === false ? isNull(licenses.overLimitSince) : undefined,
        expiringBefore
          ? and(
              isNotNull(licenses.contractEndsAt),
              gt(licenses.contractEndsAt, now),
              lte(licenses.contractEndsAt, expiringBefore),
            )
          : undefined,
        like
          ? or(
              ilike(licenses.id, like),
              exists(
                deps.db
                  .select({ one: sql`1` })
                  .from(customers)
                  .where(
                    and(
                      eq(customers.vendorId, licenses.vendorId),
                      eq(customers.mode, licenses.mode),
                      eq(customers.id, licenses.customerId),
                      ilike(customers.name, like),
                    ),
                  ),
              ),
              exists(
                deps.db
                  .select({ one: sql`1` })
                  .from(licenseKeys)
                  .where(and(eq(licenseKeys.licenseId, licenses.id), ilike(licenseKeys.keyPrefix, like))),
              ),
            )
          : undefined,
        afterPosition(window, LICENSES_ORDER),
      ),
    )
    .orderBy(...orderOf(LICENSES_ORDER))
    .limit(window.limit + 1);
  const shown = rows.slice(0, window.limit).map((row) => row.license);
  const prefixes = await currentPrefixes(
    deps.db,
    shown.map((row) => row.id),
  );
  const overrides = await overridesForMany(deps.db, shown);
  return toPage(
    rows.map((row) => row.license),
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => licenseView(row, prefixes.get(row.id) ?? null, overrides.get(row.id) as Overrides),
  );
}

export async function getLicense(deps: BaseDeps, principal: Principal, id: string) {
  const row = await ownedLicense(deps.db, principal, id, undefined, "read");
  const scope = { vendorId: row.vendorId, productId: row.productId, mode: row.mode };
  const overrides = await overridesFor(deps.db, row);
  const prefix = (await currentPrefixes(deps.db, [row.id])).get(row.id) ?? null;
  const planTerms = await planWithEntitlements(deps.db, scope, row.planId);
  const addonLimits = addonLimitsOf(await licenseCommercialOf(deps.db, row));
  const issuerKid = await currentIssuerKid(deps.db, row);
  const deleteBlockedBy = await licenseDeleteBlockers(deps.db, row);
  return {
    ...licenseView(row, prefix, overrides),
    issuerKid,
    deletable: deleteBlockedBy.length === 0,
    deleteBlockedBy,
    effective: planTerms
      ? await effectiveTerms(deps.db, planTerms.plan, planTerms.entitlements, overrides, addonLimits)
      : null,
  };
}

export async function planForLicense(tx: Tx, principal: LicenseScope, planId: string) {
  const plan = await ownedPlan(tx, principal, planId, "share").catch((error: unknown) => {
    if (error instanceof AppError && error.code === "not_found") {
      throw new AppError("unknown_plan", defineMessage("the plan does not exist"));
    }
    throw error;
  });
  if (plan.archivedAt !== null) {
    throw new AppError("plan_archived", defineMessage("the plan is archived"));
  }
  assertLicensePlan(plan);
  return { plan, entitlements: await entitlementsOfPlan(tx, plan, plan.id) };
}

function invalidContractEnd() {
  return new AppError(
    "invalid_contract_end",
    defineMessage("the end of the contract does not fit the term of the license"),
  );
}

function futureDate(value: string, now: Date): Date {
  const at = new Date(value);
  if (at <= now) {
    throw invalidContractEnd();
  }
  return at;
}

function nextContractEnd(license: LicenseRow, wanted: string | undefined, now: Date): Date | null {
  if (wanted === undefined) {
    return license.contractEndsAt;
  }
  if (license.term !== "fixed") {
    throw invalidContractEnd();
  }
  const at = new Date(wanted);
  return license.contractEndsAt?.getTime() === at.getTime() ? at : futureDate(wanted, now);
}

function changedFields(
  before: { license: LicenseRow; overrides: Overrides },
  after: {
    planId: string;
    contractEndsAt: Date | null;
    metadata: Record<string, unknown> | null;
    overrides: Overrides;
  },
): string[] {
  const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
  const checks: [string, boolean][] = [
    ["planId", after.planId === before.license.planId],
    ["overrides", same(after.overrides, before.overrides)],
    ["contractEndsAt", after.contractEndsAt?.getTime() === before.license.contractEndsAt?.getTime()],
    ["metadata", same(after.metadata, before.license.metadata)],
  ];
  return checks.filter(([, unchanged]) => !unchanged).map(([field]) => field);
}

function scheduledAfter(before: number, after: number, current: number | null): number | null {
  if (after < before) {
    return after;
  }
  return after > before ? null : current;
}

export async function insertLicense(tx: Tx, values: NewLicense, commercial: CommercialTerms, at: Date) {
  const [inserted] = await tx
    .insert(licenses)
    .values({ ...values, createdAt: at, updatedAt: at })
    .returning();
  const row = inserted as LicenseRow;
  await insertLicenseCommercial(tx, row, commercial, at);
  return row;
}

export async function createLicense(deps: Deps, principal: Principal, input: LicenseCreateInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    await assertNewLiveLicensesAllowed(tx, principal, now);
    if (principal.resellerId !== null) {
      await assertCapabilityEnabled({ ...deps, db: tx }, "resellers.issuers", principal.vendorId);
      await assertResellerIssues(tx, principal, principal.resellerId);
    }
    const { plan, entitlements } = await planForLicense(tx, principal, input.planId);
    if (plan.licensingModel === "floating") {
      await assertFloatingFits(deps, tx, {
        vendorId: principal.vendorId,
        adding: 1,
        actor: principalActor(principal),
      });
    }
    const customer = await customerForLicense(tx, principal, input.customerId);
    const scope = { vendorId: principal.vendorId, productId: plan.productId, mode: principal.mode };
    await assertProductAccepts(tx, scope);
    const term = input.term ?? (plan.termDefault === "perpetual" ? "perpetual" : "fixed");
    if (term === "perpetual" ? input.contractEndsAt !== undefined : input.contractEndsAt === undefined) {
      throw invalidContractEnd();
    }
    const contractEndsAt = input.contractEndsAt === undefined ? null : futureDate(input.contractEndsAt, now);
    const overrides = mergeOverrides(NO_OVERRIDES, input.overrides);
    const metadata = input.metadata ?? null;
    const commercial = await commercialTermsFor(tx, scope, { channel: "sales" }, input.commercial);
    const addonLimits = addonLimitsOf(commercial);
    assertAddonLimits(entitlements, overrides, addonLimits);
    await checkLicenseTerms(tx, scope, { plan, entitlements, overrides, addonLimits, metadata });
    const recipients = input.sendKey ? await contactsOf(tx, principal, customer.id) : [];
    if (input.sendKey && recipients.length === 0) {
      throw new AppError("no_contacts", defineMessage("the customer has no contacts"));
    }
    const id = newId("lic_", now);
    const row = await insertLicense(
      tx,
      {
        id,
        ...scope,
        resellerId: principal.resellerId,
        customerId: customer.id,
        planId: plan.id,
        status: "active",
        term,
        contractEndsAt,
        metadata,
      },
      commercial,
      now,
    );
    const key = newLicenseKey(principal.mode);
    await insertCurrentKey(tx, row, key, now);
    await saveOverrides(tx, row, overrides, now);
    await recordForPrincipal(tx, principal, {
      action: "license.created",
      ...licenseEventBase(row, now),
      data: { licenseId: id, planId: plan.id, term, keyPrefix: key.prefix },
    });
    if (recipients.length > 0) {
      await emailLicenseKey(tx, deps, row, recipients, key.secret);
      await recordForPrincipal(tx, principal, {
        action: "license.key_sent",
        ...licenseEventBase(row, now),
        data: { licenseId: id, contactIds: recipients.map((contact) => contact.id) },
      });
    }
    return { license: licenseView(row, key.prefix, overrides), licenseKey: key.secret };
  });
}

export async function saveOverrides(tx: Tx, license: LicenseRow, overrides: Overrides, now: Date) {
  const where = and(
    eq(licenseOverrides.vendorId, license.vendorId),
    eq(licenseOverrides.productId, license.productId),
    eq(licenseOverrides.mode, license.mode),
    eq(licenseOverrides.licenseId, license.id),
  );
  if (isEmptyOverrides(overrides)) {
    await tx.delete(licenseOverrides).where(where);
    return;
  }
  const values = {
    vendorId: license.vendorId,
    productId: license.productId,
    mode: license.mode,
    licenseId: license.id,
    ...overrides,
    updatedAt: now,
  };
  await tx
    .insert(licenseOverrides)
    .values(values)
    .onConflictDoUpdate({
      target: [
        licenseOverrides.vendorId,
        licenseOverrides.productId,
        licenseOverrides.mode,
        licenseOverrides.licenseId,
      ],
      set: { ...overrides, updatedAt: now },
    });
}

export interface UpdateContext {
  license: LicenseRow;
  overrides: Overrides;
  base: PlanTermsInput;
}

export type PatchOf = LicensePatch | ((context: UpdateContext) => LicensePatch);

export async function updateLicenseIn(
  deps: Deps,
  tx: Tx,
  scope: LicenseScope,
  actor: Actor,
  id: string,
  patchOf: PatchOf,
  now: Date,
  extra: Record<string, unknown> = {},
) {
  const before = await ownedLicense(tx, scope, id, "update");
  assertNotRevoked(before);
  const target = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
  await tx
    .select({ id: plans.id })
    .from(plans)
    .where(and(eq(plans.vendorId, before.vendorId), eq(plans.id, before.planId)))
    .for("share");
  const current = await planWithEntitlements(tx, target, before.planId);
  if (!current) {
    throw new AppError("unknown_plan", defineMessage("the plan does not exist"));
  }
  const oldOverrides = await overridesFor(tx, before);
  const patch =
    typeof patchOf === "function"
      ? patchOf({ license: before, overrides: oldOverrides, base: planTermsOf(current.entitlements) })
      : patchOf;
  const next =
    patch.planId === undefined || patch.planId === before.planId
      ? current
      : await planForLicense(tx, scope, patch.planId).then((found) => {
          if (found.plan.productId !== before.productId) {
            throw new AppError("unknown_plan", defineMessage("the plan does not exist"));
          }
          return found;
        });
  const overrides = mergeOverrides(oldOverrides, patch.overrides);
  const metadata = patch.metadata === undefined ? before.metadata : patch.metadata;
  const contractEndsAt = nextContractEnd(before, patch.contractEndsAt, now);
  await checkLicenseTerms(tx, target, {
    plan: next.plan,
    entitlements: next.entitlements,
    overrides,
    addonLimits: addonLimitsOf(await licenseCommercialOf(tx, before)),
    metadata,
  });
  const isFloating = next.plan.licensingModel === "floating";
  if (isFloating && current.plan.licensingModel !== "floating") {
    await assertFloatingFits(deps, tx, { vendorId: before.vendorId, adding: 1, actor });
  }
  const oldMax = effectiveMaxActivations(current.plan, oldOverrides);
  const newMax = effectiveMaxActivations(next.plan, overrides);
  const changed = changedFields(
    { license: before, overrides: oldOverrides },
    { planId: next.plan.id, contractEndsAt, metadata, overrides },
  );
  if (changed.length === 0) {
    return { license: licenseView(before, (await currentPrefixes(tx, [id])).get(id) ?? null, overrides), changed };
  }
  const [row] = await tx
    .update(licenses)
    .set({
      planId: next.plan.id,
      contractEndsAt,
      metadata,
      scheduledMaxActivations: scheduledAfter(oldMax, newMax, before.scheduledMaxActivations),
      revision: before.revision + 1,
      updatedAt: now,
    })
    .where(eq(licenses.id, id))
    .returning();
  const updated = row as LicenseRow;
  await saveOverrides(tx, updated, overrides, now);
  if (!isFloating && current.plan.licensingModel === "floating") {
    await releaseLicenseLeases(tx, actor, updated, now);
  }
  await recordEvent(tx, actor, {
    action: "license.updated",
    ...licenseEventBase(updated, now),
    data: { licenseId: id, changed, ...extra },
  });
  return { license: licenseView(updated, (await currentPrefixes(tx, [id])).get(id) ?? null, overrides), changed };
}

export async function updateLicense(deps: Deps, principal: Principal, id: string, patch: LicensePatch) {
  const now = deps.now();
  const { license } = await deps.db.transaction((tx) =>
    updateLicenseIn(deps, tx, principal, principalActor(principal), id, patch, now),
  );
  return license;
}

export async function deleteLicense(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const license = await ownedLicense(tx, principal, id, "update");
    const blockedBy = await licenseDeleteBlockers(tx, license);
    if (blockedBy.includes("activations")) {
      throw new AppError(
        "license_has_activations",
        defineMessage("the license has activations or issued documents and cannot be deleted"),
      );
    }
    if (blockedBy.length > 0) {
      throw new AppError(
        "license_in_use",
        defineMessage(
          "the license is held by orders, subscriptions, trials, usage, downloads or simulator runs and cannot be deleted",
        ),
        {},
        { blockedBy },
      );
    }
    await tx
      .delete(activationLinks)
      .where(
        and(
          eq(activationLinks.vendorId, license.vendorId),
          eq(activationLinks.licenseId, id),
          isNull(activationLinks.redeemedAt),
        ),
      );
    await tx.delete(licenseKeys).where(eq(licenseKeys.licenseId, id));
    await tx.delete(licenses).where(eq(licenses.id, id));
    await recordForPrincipal(tx, principal, {
      action: "license.deleted",
      ...licenseEventBase(license, now),
      data: { licenseId: id, planId: license.planId },
    });
  });
}

export interface DocumentPreview {
  claims: Record<string, unknown>;
  src: string;
  lifeSeconds: DocumentTerms["life"];
  termsDigest: string;
  clamped: DocumentTerms["clamped"];
  issuerActive: boolean;
}

export async function previewDocument(deps: Deps, principal: Principal, id: string): Promise<DocumentPreview> {
  const row = await ownedLicense(deps.db, principal, id);
  return deps.db.transaction(async (tx) => {
    const signer = await currentSignerTerms(tx, scopeOf(row), row.resellerId);
    const terms = await documentTerms(deps, tx, row, signer?.ceiling ?? OPEN_CEILING);
    return {
      claims: { ...terms.claims },
      src: terms.src,
      lifeSeconds: terms.life,
      termsDigest: terms.termsHash,
      clamped: terms.clamped,
      issuerActive: signer !== null,
    };
  });
}

export async function vendorOfLicense(db: Db | Tx, licenseId: string): Promise<string | null> {
  const [row] = await db.execute<{ vendorId: string | null }>(
    sql`select license_vendor_id(${licenseId}) as "vendorId"`,
  );
  return row?.vendorId ?? null;
}
