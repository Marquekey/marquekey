import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

export const SALE_MODES = ["sales_led", "self_service", "hybrid"] as const;
export type SaleMode = (typeof SALE_MODES)[number];

export const SWITCHES = [
  "storeEnabled",
  "checkoutEnabled",
  "trialsEnabled",
  "portalEnabled",
  "portalOfflineEnabled",
  "portalDownloadsEnabled",
  "contactSalesEnabled",
  "paymentLinksEnabled",
] as const;
export type Switch = (typeof SWITCHES)[number];

export type Missing =
  | "published_plan"
  | "stripe_connection"
  | "trial_plan"
  | "portal"
  | "contact_destination"
  | "went_live"
  | "stripe_emails_confirmation"
  | "external_payment_source";

export type Interval = "P1M" | "P3M" | "P6M" | "P1Y";
export type PricingModel = "plans" | "calculator";

export interface StoreSettings extends Record<Switch, boolean> {
  productId: string;
  mode: "test" | "live";
  saleMode: SaleMode;
  pricingModels: PricingModel[];
  currency: string;
  intervals: { interval: Interval; discountPercent: number; enabled: boolean }[];
  allFeaturesMonthly: number | null;
  instancesMax: number | null;
  renewalMarginDays: number | null;
  dunningSuspendAfterDays: number | null;
  deepLinkScheme: string | null;
  contactSales: { emails: string[]; chatIntegrationIds: string[] };
  trial: { days: number | null };
  updatedAt: string;
}

export interface SaleModeResult {
  settings: StoreSettings;
  skipped: { switch: Switch; missing: Missing[] }[];
}

export const STORE_SETTINGS_KEY = ["store-settings"] as const;

export const storeSettingsQuery = (productId: string) =>
  queryOptions({
    queryKey: [...STORE_SETTINGS_KEY, productId],
    queryFn: () => api<StoreSettings>("GET", `/v1/store-settings/${productId}`),
  });
