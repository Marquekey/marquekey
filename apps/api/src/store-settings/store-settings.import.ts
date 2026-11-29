import type { BaseDeps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import { StoreSettingsInput } from "./store-settings.schemas.ts";
import { validatedStoreSettings } from "./store-settings.service.ts";

type Row = Record<string, unknown>;

function isSameList(imported: unknown, normalized: readonly unknown[] | undefined) {
  if (normalized === undefined) {
    return true;
  }
  return (
    Array.isArray(imported) &&
    imported.length === normalized.length &&
    imported.every((value, index) => value === normalized[index])
  );
}

function changesOf(input: StoreSettingsInput, limit: number) {
  try {
    return validatedStoreSettings(input, limit);
  } catch (error) {
    if (error instanceof AppError) {
      return null;
    }
    throw error;
  }
}

export async function importedStoreSettingsCheck(db: BaseDeps["db"], vendorId: string) {
  const limit = await vendorSetting(db, vendorId, "store.contactSalesMaxEmails");
  return (row: Row): string | null => {
    const contactSales = row.contact_sales as { emails?: unknown; chatIntegrationIds?: unknown } | null;
    const parsed = StoreSettingsInput.safeParse({
      storeEnabled: row.store_enabled,
      checkoutEnabled: row.checkout_enabled,
      trialsEnabled: row.trials_enabled,
      portalEnabled: row.portal_enabled,
      portalOfflineEnabled: row.portal_offline_enabled,
      portalDownloadsEnabled: row.portal_downloads_enabled,
      contactSalesEnabled: row.contact_sales_enabled,
      paymentLinksEnabled: row.payment_links_enabled,
      contactSales: row.contact_sales,
      trial: { days: (row.trial as { days?: unknown } | null)?.days ?? null },
      deepLinkScheme: row.deep_link_scheme,
      instancesMax: row.instances_max,
      renewalMarginDays: row.renewal_margin_days,
      dunningSuspendAfterDays: row.dunning_suspend_after_days,
      currency: row.currency,
      pricingModels: row.pricing_models,
      intervals: row.intervals,
      allFeaturesMonthly: row.all_features_monthly,
    });
    const changes = parsed.success ? changesOf(parsed.data, limit) : null;
    if (changes === null) {
      return "invalid_store_settings";
    }
    const isNormalized =
      isSameList(contactSales?.emails ?? [], changes.contactSales?.emails as unknown[] | undefined) &&
      isSameList(
        contactSales?.chatIntegrationIds ?? [],
        changes.contactSales?.chatIntegrationIds as unknown[] | undefined,
      ) &&
      isSameList(row.pricing_models, changes.pricingModels);
    return isNormalized ? null : "invalid_store_settings";
  };
}
