import { textOverrides } from "@marquekey/db/text-overrides";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { BaseDeps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { servedSite } from "../infra/host-routing.ts";
import { productOfSiteOrNone } from "../infra/products.ts";
import { SITE_TEXT_KEYS, type TextKey } from "./text-overrides.keys.ts";

const DEFAULT_LOCALE = "en";

interface TextScope {
  vendorId: string;
  productId: string | null;
  locale: string;
  defaultLocale: string;
}

export async function resolveTexts<K extends TextKey>(
  db: BaseDeps["db"],
  scope: TextScope,
  keys: readonly K[],
): Promise<Record<K, string>> {
  const locales = [...new Set([scope.locale, scope.defaultLocale])];
  const rows = await db
    .select()
    .from(textOverrides)
    .where(
      and(
        eq(textOverrides.vendorId, scope.vendorId),
        inArray(textOverrides.key, [...keys]),
        inArray(textOverrides.locale, locales),
        scope.productId === null
          ? isNull(textOverrides.productId)
          : or(isNull(textOverrides.productId), eq(textOverrides.productId, scope.productId)),
      ),
    );
  const order = locales.flatMap((locale) => [scope.productId, null].map((productId) => ({ locale, productId })));
  return Object.fromEntries(
    keys.map((key) => {
      for (const step of order) {
        const row = rows.find(
          (candidate) =>
            candidate.key === key && candidate.locale === step.locale && candidate.productId === step.productId,
        );
        if (row) {
          return [key, row.value];
        }
      }
      return [key, ""];
    }),
  ) as Record<K, string>;
}

export async function siteTextsOfHost(
  deps: BaseDeps,
  hostname: string,
  choice: { product: string | undefined; locale: string },
) {
  const site = await servedSite(deps, hostname);
  if (!site) {
    throw new AppError("not_found", defineMessage("brand not found"));
  }
  const product = await productOfSiteOrNone(deps.db, site, choice.product);
  return resolveTexts(
    deps.db,
    {
      vendorId: site.vendorId,
      productId: product?.id ?? null,
      locale: choice.locale,
      defaultLocale: product?.defaultLocale ?? DEFAULT_LOCALE,
    },
    SITE_TEXT_KEYS,
  );
}
