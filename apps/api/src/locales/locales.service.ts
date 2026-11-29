import { isNotDeletedVendor, vendors } from "@marquekey/db/vendors";
import { LOCALES, resolveLocale, SOURCE_LOCALE } from "@marquekey/i18n";
import type { BaseDeps } from "../infra/context.ts";
import { vendorSetting } from "../infra/settings.ts";

export async function defaultLocaleOf(deps: Pick<BaseDeps, "db">) {
  const rows = await deps.db.select({ id: vendors.id }).from(vendors).where(isNotDeletedVendor).limit(2);
  const [only] = rows;
  if (rows.length !== 1 || !only) {
    return SOURCE_LOCALE;
  }
  return resolveLocale(await vendorSetting(deps.db, only.id, "locales.default")) ?? SOURCE_LOCALE;
}

export async function listLocales(deps: Pick<BaseDeps, "db">) {
  return { default: await defaultLocaleOf(deps), available: LOCALES.map(({ code, name }) => ({ code, name })) };
}
