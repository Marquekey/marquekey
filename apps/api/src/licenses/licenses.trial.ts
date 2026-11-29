import type { Mode } from "@marquekey/contracts/primitives";
import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { plans } from "@marquekey/db/plans";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertNewLiveLicensesAllowed } from "../cloud-plans/cloud-plans.limits.ts";
import { assertFloatingFits, releaseLicenseLeases } from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Actor, Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import {
  addonLimitsOf,
  commercialTermsFor,
  licenseCommercialOf,
  replaceLicenseCommercial,
} from "../license-commercial/license-commercial.service.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import type { LicenseRow } from "./licenses.documents.ts";
import { insertCurrentKey, newLicenseKey } from "./licenses.keys.ts";
import { insertLicense, planForLicense } from "./licenses.service.ts";
import type { StoreLicenseScope } from "./licenses.store.ts";
import { checkLicenseTerms, NO_OVERRIDES, overridesFor } from "./licenses.terms.ts";
import { assertNotRevoked, licenseEventBase } from "./licenses.view.ts";

async function productPlan(tx: Tx, scope: StoreLicenseScope, planId: string) {
  const found = await planForLicense(
    tx,
    {
      vendorId: scope.vendorId,
      mode: scope.mode as Mode,
      resellerId: scope.resellerId,
      apiKey: null,
      productIds: [scope.productId],
    },
    planId,
  );
  await assertProductAccepts(tx, scope);
  return found;
}

export async function issueTrialLicense(
  tx: Tx,
  scope: StoreLicenseScope,
  input: { customerId: string; planId: string; contractEndsAt: Date },
  actor: Actor,
  at: Date,
): Promise<{ license: LicenseRow; licenseKey: string }> {
  await assertNewLiveLicensesAllowed(tx, scope, at);
  const { plan, entitlements } = await productPlan(tx, scope, input.planId);
  await checkLicenseTerms(tx, scope, { plan, entitlements, overrides: NO_OVERRIDES, addonLimits: {}, metadata: null });
  const id = newId("lic_", at);
  const license = await insertLicense(
    tx,
    {
      id,
      ...scope,
      customerId: input.customerId,
      planId: plan.id,
      status: "active",
      term: "trial",
      contractEndsAt: input.contractEndsAt,
      metadata: null,
    },
    await commercialTermsFor(tx, scope, { channel: "trial" }),
    at,
  );
  const key = newLicenseKey(scope.mode);
  await insertCurrentKey(tx, license, key, at);
  await recordEvent(tx, actor, {
    action: "license.created",
    ...licenseEventBase(license, at),
    data: { licenseId: id, planId: plan.id, term: "trial", keyPrefix: key.prefix, channel: "trial" },
  });
  return { license, licenseKey: key.secret };
}

export async function setTrialEnd(tx: Tx, license: LicenseRow, endsAt: Date, at: Date): Promise<LicenseRow> {
  assertNotRevoked(license);
  const [row] = await tx
    .update(licenses)
    .set({ contractEndsAt: endsAt, revision: license.revision + 1, updatedAt: at })
    .where(eq(licenses.id, license.id))
    .returning();
  return row as LicenseRow;
}

async function licensingModelOf(tx: Tx, license: LicenseRow) {
  const [row] = await tx
    .select({ licensingModel: plans.licensingModel })
    .from(plans)
    .where(
      and(
        eq(plans.vendorId, license.vendorId),
        eq(plans.productId, license.productId),
        eq(plans.mode, license.mode),
        eq(plans.id, license.planId),
      ),
    );
  return row?.licensingModel ?? null;
}

export async function convertTrialLicense(
  deps: Deps,
  tx: Tx,
  license: LicenseRow,
  input: { planId: string; contractEndsAt: Date | null },
  actor: Actor,
  at: Date,
): Promise<LicenseRow> {
  assertNotRevoked(license);
  const { plan, entitlements } = await productPlan(tx, license, input.planId);
  if (plan.termDefault === "trial") {
    throw new AppError("invalid_terms", defineMessage("convert the trial to a plan that is not a trial plan"));
  }
  const term = plan.termDefault === "perpetual" ? "perpetual" : "fixed";
  const contractEndsAt = term === "perpetual" ? null : input.contractEndsAt;
  if (term === "fixed" && (contractEndsAt === null || contractEndsAt <= at)) {
    throw new AppError(
      "invalid_contract_end",
      defineMessage("the end of the contract does not fit the term of the license"),
    );
  }
  const current = await licenseCommercialOf(tx, license, "update");
  const overrides = await overridesFor(tx, license);
  const addonLimits = addonLimitsOf(current);
  await checkLicenseTerms(tx, license, { plan, entitlements, overrides, addonLimits, metadata: license.metadata });
  const wasFloating = (await licensingModelOf(tx, license)) === "floating";
  const isFloating = plan.licensingModel === "floating";
  if (isFloating && !wasFloating) {
    await assertFloatingFits(deps, tx, { vendorId: license.vendorId, adding: 1, actor });
  }
  const [row] = await tx
    .update(licenses)
    .set({ planId: plan.id, term, contractEndsAt, revision: license.revision + 1, updatedAt: at })
    .where(eq(licenses.id, license.id))
    .returning();
  const updated = row as LicenseRow;
  if (wasFloating && !isFloating) {
    await releaseLicenseLeases(tx, actor, updated, at);
  }
  const commercial = await commercialTermsFor(tx, license, { channel: "sales" });
  await replaceLicenseCommercial(tx, current, { ...commercial, addons: current.addons }, at);
  await recordEvent(tx, actor, {
    action: "license.updated",
    ...licenseEventBase(updated, at),
    data: { licenseId: license.id, changed: ["planId", "term", "contractEndsAt", "commercial"], channel: "sales" },
  });
  return updated;
}
