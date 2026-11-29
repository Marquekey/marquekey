import type { LicenseSuspensionReason } from "@marquekey/contracts/enums";
import type { Mode } from "@marquekey/contracts/primitives";
import type { Tx } from "@marquekey/db";
import { licenses } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { releaseLicenseLeases } from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Actor } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import {
  addonLimitsOf,
  type CommercialTerms,
  licenseCommercialOf,
  replaceLicenseCommercial,
} from "../license-commercial/license-commercial.service.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import type { LicenseRow } from "./licenses.documents.ts";
import { insertCurrentKey, newLicenseKey } from "./licenses.keys.ts";
import { insertLicense, planForLicense, saveOverrides } from "./licenses.service.ts";
import { assertAddonLimits, checkLicenseTerms, mergeOverrides, NO_OVERRIDES, overridesFor } from "./licenses.terms.ts";
import { assertNotRevoked, licenseEventBase } from "./licenses.view.ts";

export type PaymentSuspension = Extract<LicenseSuspensionReason, "refund" | "dispute" | "dunning">;

export interface StoreLicenseScope {
  vendorId: string;
  productId: string;
  mode: string;
  resellerId: string | null;
}

export interface StoreLicenseTerms {
  planId: string;
  term: "subscription" | "perpetual" | "fixed";
  featuresAdd: readonly string[];
  limits?: Readonly<Record<string, number>> | undefined;
  maxActivations: number;
  paidThroughAt: Date | null;
  contractEndsAt: Date | null;
  suspension: PaymentSuspension | null;
  commercial: CommercialTerms;
}

const SYSTEM: Actor = { type: "system" };
const SUSPENSION_RANK: Record<LicenseSuspensionReason, number> = { manual: 0, dunning: 1, refund: 2, dispute: 3 };

type CheckedTerms = Pick<StoreLicenseTerms, "planId" | "featuresAdd" | "limits" | "maxActivations" | "commercial">;

export interface StoreTermsChange extends CheckedTerms {
  scheduledMaxActivations: number | null;
}

function providerOf(commercial: CommercialTerms) {
  return commercial.providerId === null ? {} : { providerId: commercial.providerId };
}

async function checkedTerms(tx: Tx, scope: StoreLicenseScope, terms: CheckedTerms) {
  const { plan, entitlements } = await planForLicense(
    tx,
    {
      vendorId: scope.vendorId,
      mode: scope.mode as Mode,
      resellerId: scope.resellerId,
      apiKey: null,
      productIds: null,
    },
    terms.planId,
  );
  if (plan.productId !== scope.productId) {
    throw new AppError("unknown_plan", defineMessage("the plan does not exist"));
  }
  await assertProductAccepts(tx, scope);
  const overrides = mergeOverrides(NO_OVERRIDES, {
    featuresAdd: [...terms.featuresAdd],
    ...(terms.limits === undefined ? {} : { limits: { ...terms.limits } }),
    maxActivations: terms.maxActivations === plan.maxActivations ? null : terms.maxActivations,
  });
  const addonLimits = addonLimitsOf(terms.commercial);
  assertAddonLimits(entitlements, overrides, addonLimits);
  await checkLicenseTerms(tx, scope, { plan, entitlements, overrides, addonLimits, metadata: null });
  return { plan, overrides };
}

export async function issueStoreLicense(
  tx: Tx,
  scope: StoreLicenseScope,
  customerId: string,
  terms: StoreLicenseTerms,
  at: Date,
): Promise<{ license: LicenseRow; licenseKey: string }> {
  const { plan, overrides } = await checkedTerms(tx, scope, terms);
  const id = newId("lic_", at);
  const license = await insertLicense(
    tx,
    {
      id,
      ...scope,
      customerId,
      planId: plan.id,
      status: terms.suspension === null ? "active" : "suspended",
      suspensionReason: terms.suspension,
      term: terms.term,
      paidThroughAt: terms.paidThroughAt,
      contractEndsAt: terms.contractEndsAt,
      metadata: null,
    },
    terms.commercial,
    at,
  );
  const key = newLicenseKey(scope.mode);
  await insertCurrentKey(tx, license, key, at);
  await saveOverrides(tx, license, overrides, at);
  await recordEvent(tx, SYSTEM, {
    action: "license.created",
    ...licenseEventBase(license, at),
    data: {
      licenseId: id,
      planId: plan.id,
      term: terms.term,
      keyPrefix: key.prefix,
      channel: terms.commercial.channel,
      ...providerOf(terms.commercial),
    },
  });
  if (terms.suspension !== null) {
    await recordEvent(tx, SYSTEM, {
      action: "license.suspended",
      ...licenseEventBase(license, at),
      data: {
        licenseId: id,
        from: "active",
        to: "suspended",
        reason: terms.suspension,
        ...providerOf(terms.commercial),
      },
    });
  }
  return { license, licenseKey: key.secret };
}

export async function lockStoreLicense(tx: Tx, scope: StoreLicenseScope, id: string): Promise<LicenseRow | null> {
  const [row] = await tx
    .select()
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        eq(licenses.id, id),
      ),
    )
    .for("update");
  return row ?? null;
}

export function assertContractKept(
  license: Pick<LicenseRow, "term" | "contractEndsAt">,
  contractEndsAt: Date | null,
): void {
  if (license.term === "trial" || license.contractEndsAt === null || contractEndsAt === null) {
    return;
  }
  if (contractEndsAt < license.contractEndsAt) {
    throw new AppError(
      "invalid_terms",
      defineMessage("the license is already paid beyond this period: renew it when its contract ends"),
    );
  }
}

export async function applyStoreTerms(
  tx: Tx,
  scope: StoreLicenseScope,
  licenseId: string,
  terms: StoreLicenseTerms,
  at: Date,
): Promise<LicenseRow> {
  const before = await lockStoreLicense(tx, scope, licenseId);
  if (!before) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  if (before.status !== "active") {
    throw new AppError("invalid_transition", defineMessage("only an active license can be bought again"));
  }
  const { plan, overrides } = await checkedTerms(tx, scope, terms);
  const kept = await overridesFor(tx, before);
  const [row] = await tx
    .update(licenses)
    .set({
      planId: plan.id,
      term: terms.term,
      paidThroughAt: terms.paidThroughAt,
      contractEndsAt: terms.contractEndsAt,
      status: terms.suspension === null ? "active" : "suspended",
      suspensionReason: terms.suspension,
      scheduledMaxActivations: null,
      revision: before.revision + 1,
      updatedAt: at,
    })
    .where(eq(licenses.id, licenseId))
    .returning();
  const updated = row as LicenseRow;
  if (plan.licensingModel !== "floating") {
    await releaseLicenseLeases(tx, SYSTEM, updated, at);
  }
  await saveOverrides(
    tx,
    updated,
    mergeOverrides(kept, {
      featuresAdd: overrides.featuresAdd,
      maxActivations: overrides.maxActivations,
      ...(terms.limits === undefined ? {} : { limits: overrides.limits }),
    }),
    at,
  );
  await replaceLicenseCommercial(tx, await licenseCommercialOf(tx, updated, "update"), terms.commercial, at);
  await recordEvent(tx, SYSTEM, {
    action: "license.updated",
    ...licenseEventBase(updated, at),
    data: {
      licenseId,
      changed: ["planId", "term", "contractEndsAt", "overrides", "commercial"],
      channel: terms.commercial.channel,
      ...providerOf(terms.commercial),
    },
  });
  if (terms.suspension !== null) {
    await recordEvent(tx, SYSTEM, {
      action: "license.suspended",
      ...licenseEventBase(updated, at),
      data: { licenseId, from: "active", to: "suspended", reason: terms.suspension, ...providerOf(terms.commercial) },
    });
  }
  return updated;
}

export async function changeStoreTerms(
  tx: Tx,
  scope: StoreLicenseScope,
  licenseId: string,
  change: StoreTermsChange,
  at: Date,
  extra: Record<string, unknown> = {},
): Promise<LicenseRow> {
  const before = await lockStoreLicense(tx, scope, licenseId);
  if (!before) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
  assertNotRevoked(before);
  const { plan, overrides } = await checkedTerms(tx, scope, change);
  const kept = await overridesFor(tx, before);
  const [row] = await tx
    .update(licenses)
    .set({
      planId: plan.id,
      scheduledMaxActivations: change.scheduledMaxActivations,
      revision: before.revision + 1,
      updatedAt: at,
    })
    .where(eq(licenses.id, licenseId))
    .returning();
  const updated = row as LicenseRow;
  if (plan.licensingModel !== "floating") {
    await releaseLicenseLeases(tx, SYSTEM, updated, at);
  }
  await saveOverrides(
    tx,
    updated,
    mergeOverrides(kept, { featuresAdd: overrides.featuresAdd, maxActivations: overrides.maxActivations }),
    at,
  );
  await replaceLicenseCommercial(tx, await licenseCommercialOf(tx, updated, "update"), change.commercial, at);
  await recordEvent(tx, SYSTEM, {
    action: "license.updated",
    ...licenseEventBase(updated, at),
    data: { licenseId, changed: ["planId", "overrides", "commercial"], channel: change.commercial.channel, ...extra },
  });
  return updated;
}

export async function scheduleStoreMaxActivations(
  tx: Tx,
  license: LicenseRow,
  maxActivations: number,
  at: Date,
  extra: Record<string, unknown> = {},
) {
  await tx
    .update(licenses)
    .set({ scheduledMaxActivations: maxActivations, updatedAt: at })
    .where(eq(licenses.id, license.id));
  await recordEvent(tx, SYSTEM, {
    action: "license.updated",
    ...licenseEventBase(license, at),
    data: {
      licenseId: license.id,
      changed: ["scheduledMaxActivations"],
      scheduledMaxActivations: maxActivations,
      ...extra,
    },
  });
}

export async function changeStoreCommercial(
  tx: Tx,
  license: LicenseRow,
  commercial: CommercialTerms,
  at: Date,
  extra: Record<string, unknown> = {},
) {
  const { changed } = await replaceLicenseCommercial(
    tx,
    await licenseCommercialOf(tx, license, "update"),
    commercial,
    at,
  );
  if (!changed) {
    return;
  }
  await recordEvent(tx, SYSTEM, {
    action: "license.updated",
    ...licenseEventBase(license, at),
    data: { licenseId: license.id, changed: ["commercial"], channel: "store", ...extra },
  });
}

export async function suspendForPayment(
  tx: Tx,
  license: LicenseRow,
  reason: PaymentSuspension,
  at: Date,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const current = license.suspensionReason;
  const isActive = license.status === "active";
  const isOutranked =
    license.status === "suspended" &&
    current !== null &&
    current !== "manual" &&
    SUSPENSION_RANK[reason] > SUSPENSION_RANK[current];
  if (!isActive && !isOutranked) {
    return false;
  }
  await tx
    .update(licenses)
    .set({
      status: "suspended",
      suspensionReason: reason,
      revision: sql`${licenses.revision} + ${isActive ? 1 : 0}`,
      updatedAt: at,
    })
    .where(eq(licenses.id, license.id));
  await recordEvent(tx, SYSTEM, {
    action: isActive ? "license.suspended" : "license.updated",
    ...licenseEventBase(license, at),
    data: isActive
      ? { licenseId: license.id, from: "active", to: "suspended", reason, ...extra }
      : { licenseId: license.id, changed: ["suspensionReason"], from: current, reason, ...extra },
  });
  return true;
}

export async function resumeFromDunning(tx: Tx, license: LicenseRow, at: Date, extra: Record<string, unknown> = {}) {
  if (license.status !== "suspended" || license.suspensionReason !== "dunning") {
    return false;
  }
  await tx
    .update(licenses)
    .set({ status: "active", suspensionReason: null, revision: sql`${licenses.revision} + 1`, updatedAt: at })
    .where(eq(licenses.id, license.id));
  await recordEvent(tx, SYSTEM, {
    action: "license.resumed",
    ...licenseEventBase(license, at),
    data: { licenseId: license.id, from: "suspended", to: "active", reason: "dunning", ...extra },
  });
  return true;
}

export async function renewStoreLicense(
  tx: Tx,
  license: LicenseRow,
  window: { paidThroughAt: Date; contractEndsAt: Date },
  at: Date,
  extra: Record<string, unknown> = {},
): Promise<boolean> {
  const isSame =
    license.paidThroughAt?.getTime() === window.paidThroughAt.getTime() &&
    license.contractEndsAt?.getTime() === window.contractEndsAt.getTime();
  if (isSame) {
    return false;
  }
  await tx
    .update(licenses)
    .set({
      paidThroughAt: window.paidThroughAt,
      contractEndsAt: window.contractEndsAt,
      revision: sql`${licenses.revision} + 1`,
      updatedAt: at,
    })
    .where(eq(licenses.id, license.id));
  if (license.paidThroughAt !== null && window.paidThroughAt > license.paidThroughAt) {
    await recordEvent(tx, SYSTEM, {
      action: "license.renewed",
      ...licenseEventBase(license, at),
      data: {
        licenseId: license.id,
        from: license.paidThroughAt.toISOString(),
        to: window.paidThroughAt.toISOString(),
        ...extra,
      },
    });
  }
  return true;
}
