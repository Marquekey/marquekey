import type { Actor, Deps, Tx } from "../infra/context.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import type { BulkActionInput } from "./licenses.bulk.schemas.ts";
import { type LicensePatch, type PatchOf, type UpdateContext, updateLicenseIn } from "./licenses.service.ts";
import type { OverridesPatch } from "./licenses.terms.ts";
import { transitionLicenseIn } from "./licenses.transitions.ts";
import { type LicenseScope, ownedLicense } from "./licenses.view.ts";

const sameSet = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

function featuresPatch(context: UpdateContext, features: readonly string[], add: boolean): LicensePatch {
  const { overrides, base } = context;
  const inPlan = (code: string) => base.wildcard || base.features.includes(code);
  const wanted = new Set(features);
  const featuresAdd = new Set(overrides.featuresAdd);
  const featuresRemove = new Set(overrides.featuresRemove);
  for (const code of wanted) {
    if (add) {
      featuresRemove.delete(code);
      if (!inPlan(code)) {
        featuresAdd.add(code);
      }
    } else {
      featuresAdd.delete(code);
      if (inPlan(code)) {
        featuresRemove.add(code);
      }
    }
  }
  const nextAdd = [...featuresAdd].sort();
  const nextRemove = [...featuresRemove].sort();
  if (sameSet(nextAdd, overrides.featuresAdd) && sameSet(nextRemove, overrides.featuresRemove)) {
    return {};
  }
  return { overrides: { featuresAdd: nextAdd, featuresRemove: nextRemove } };
}

function limitsPatch(context: UpdateContext, change: (limits: Record<string, number>) => void): LicensePatch {
  const limits = { ...context.overrides.limits };
  change(limits);
  const keys = Object.keys(limits);
  const isSame =
    keys.length === Object.keys(context.overrides.limits).length &&
    keys.every((key) => context.overrides.limits[key] === limits[key]);
  return isSame ? {} : { overrides: { limits } satisfies OverridesPatch };
}

function patchOf(action: BulkActionInput): PatchOf | null {
  switch (action.type) {
    case "addFeatures":
      return (context) => featuresPatch(context, action.features, true);
    case "removeFeatures":
      return (context) => featuresPatch(context, action.features, false);
    case "setLimits":
      return (context) =>
        limitsPatch(context, (limits) => {
          Object.assign(limits, action.limits);
        });
    case "removeLimits":
      return (context) =>
        limitsPatch(context, (limits) => {
          for (const code of action.limits) {
            delete limits[code];
          }
        });
    case "changePlan":
      return { planId: action.planId };
    case "suspend":
    case "resume":
      return null;
  }
}

export function isTransition(
  action: BulkActionInput,
): action is Extract<BulkActionInput, { type: "suspend" | "resume" }> {
  return action.type === "suspend" || action.type === "resume";
}

export async function applyToLicense(
  deps: Deps,
  tx: Tx,
  scope: LicenseScope,
  actor: Actor,
  licenseId: string,
  action: BulkActionInput,
  now: Date,
  bulkId: string,
): Promise<"changed" | "unchanged"> {
  const extra = { bulkId };
  if (isTransition(action)) {
    const license = await ownedLicense(tx, scope, licenseId, "update");
    const target = action.type === "suspend" ? "suspended" : "active";
    if (license.status === target) {
      return "unchanged";
    }
    await transitionLicenseIn(tx, scope, actor, licenseId, action.type, now, extra);
    return "changed";
  }
  const license = await ownedLicense(tx, scope, licenseId);
  await assertProductAccepts(tx, license);
  const patch = patchOf(action) as PatchOf;
  const { changed } = await updateLicenseIn(deps, tx, scope, actor, licenseId, patch, now, extra);
  return changed.length > 0 ? "changed" : "unchanged";
}
