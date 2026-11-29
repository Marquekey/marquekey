import { defineMessage } from "@marquekey/i18n";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { annualAmountOf } from "../license-commercial/license-commercial.annual.ts";
import {
  addonLimitsOf,
  type CommercialInput,
  commercialTermsFor,
  commercialView,
  hasLiveSubscription,
  licenseCommercialOf,
  replaceLicenseCommercial,
} from "../license-commercial/license-commercial.service.ts";
import { planWithEntitlements } from "../plans/plans.service.ts";
import { assertAddonLimits, checkLicenseTerms, overridesFor } from "./licenses.terms.ts";
import { assertNotRevoked, licenseEventBase, ownedLicense } from "./licenses.view.ts";

export async function getLicenseCommercial(deps: BaseDeps, principal: Principal, id: string) {
  const license = await ownedLicense(deps.db, principal, id);
  return commercialView(await licenseCommercialOf(deps.db, license));
}

export async function putLicenseCommercial(deps: BaseDeps, principal: Principal, id: string, input: CommercialInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const license = await ownedLicense(tx, principal, id, "update");
    assertNotRevoked(license);
    const scope = { vendorId: license.vendorId, productId: license.productId, mode: license.mode };
    const current = await licenseCommercialOf(tx, license, "update");
    if (current.channel !== "sales" && (await hasLiveSubscription(tx, license))) {
      throw new AppError("subscription_active", defineMessage("This license has a live subscription"));
    }
    const terms = await commercialTermsFor(
      tx,
      scope,
      { channel: "sales", storePlanId: current.storePlanId },
      input,
      current.addons,
    );
    const planTerms = await planWithEntitlements(tx, scope, license.planId);
    if (!planTerms) {
      throw new AppError("unknown_plan", defineMessage("the plan does not exist"));
    }
    const overrides = await overridesFor(tx, license);
    const addonLimits = addonLimitsOf(terms);
    assertAddonLimits(planTerms.entitlements, overrides, addonLimits);
    await checkLicenseTerms(tx, scope, {
      plan: planTerms.plan,
      entitlements: planTerms.entitlements,
      overrides,
      addonLimits,
      metadata: license.metadata,
    });
    const { row, changed } = await replaceLicenseCommercial(tx, current, terms, now);
    if (changed) {
      await recordForPrincipal(tx, principal, {
        action: "license.updated",
        ...licenseEventBase(license, now),
        data: {
          licenseId: license.id,
          changed: ["commercial"],
          annualAmount: {
            from: annualAmountOf({ ...current, term: license.term }),
            to: annualAmountOf({ ...row, term: license.term }),
          },
        },
      });
    }
    return commercialView(row);
  });
}
