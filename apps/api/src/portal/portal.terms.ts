import { productFeatures, productLimits } from "@marquekey/db/catalog";
import { addDays } from "@marquekey/platform/time";
import { and, eq, inArray } from "drizzle-orm";
import { placeRules, placesTaken } from "../activations/activations.service.ts";
import { type Deps, scopeOf } from "../infra/context.ts";
import { vendorSetting } from "../infra/settings.ts";
import { documentTerms, type LicenseRow } from "../licenses/licenses.documents.ts";
import { OPEN_CEILING } from "../licenses/licenses.limits.ts";
import { currentSignerTerms } from "../trust/trust.sign.ts";
import { currentUsage } from "../usage/usage.limits.ts";
import { maxUsageObserved } from "../usage/usage.read.ts";

function labelIn(labels: Record<string, string>, locale: string, fallback: string): string {
  return labels[locale] ?? labels.en ?? fallback;
}

export async function licenseTermsView(deps: Deps, license: LicenseRow, locale: string) {
  return deps.db.transaction(async (tx) => {
    const signer = await currentSignerTerms(tx, scopeOf(license), license.resellerId);
    const { claims } = await documentTerms(deps, tx, license, signer?.ceiling ?? OPEN_CEILING);
    const limitKeys = Object.keys(claims.limits);
    const features = await tx
      .select({ key: productFeatures.key, labels: productFeatures.labels })
      .from(productFeatures)
      .where(
        and(
          eq(productFeatures.vendorId, license.vendorId),
          eq(productFeatures.productId, license.productId),
          inArray(productFeatures.key, claims.features.concat("")),
        ),
      );
    const limits = await tx
      .select({ key: productLimits.key, labels: productLimits.labels, unit: productLimits.unit })
      .from(productLimits)
      .where(
        and(
          eq(productLimits.vendorId, license.vendorId),
          eq(productLimits.productId, license.productId),
          inArray(productLimits.key, limitKeys.concat("")),
        ),
      );
    const showUsage = await vendorSetting(tx, license.vendorId, "portal.showUsage");
    const days = await vendorSetting(tx, license.vendorId, "usage.defaultPeriodDays");
    const to = deps.now();
    const from = addDays(to, -days);
    const { holdsPlace } = await placeRules(tx, license);
    return {
      placesInUse: await placesTaken(tx, license, { instanceJkt: "", holdsPlace, now: to }),
      features: claims.features.map((key) => ({
        code: key,
        label: labelIn(features.find((row) => row.key === key)?.labels ?? {}, locale, key),
      })),
      limits: limitKeys.map((key) => {
        const row = limits.find((candidate) => candidate.key === key);
        return {
          code: key,
          label: labelIn(row?.labels ?? {}, locale, key),
          unit: row?.unit ?? null,
          max: claims.limits[key] ?? 0,
        };
      }),
      usage: showUsage
        ? {
            from: from.toISOString(),
            to: to.toISOString(),
            current: await currentUsage(tx, license),
            maxObserved: await maxUsageObserved(
              tx,
              { vendorId: license.vendorId, licenseId: license.id },
              { from, to },
            ),
          }
        : null,
    };
  });
}
