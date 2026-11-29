import type { PoweredByLink } from "@marquekey/ui/powered-by.tsx";

export type Interval = "P1M" | "P3M" | "P6M" | "P1Y";
export type Billing = Interval | "perpetual";

export interface StoreAccount {
  id: string;
  email: string;
  name: string | null;
  locale: string;
  contacts: { contactId: string; customerId: string; customerName: string; portalRole: "viewer" | "manager" }[];
  needsProfile: boolean;
}

export interface PublicBrand {
  configured: boolean;
  name: string;
  supportEmail: string | null;
  supportUrl: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  legalName: string | null;
  assets: { logoLight: string | null; logoDark: string | null; favicon: string | null };
  texts: Record<string, string>;
  poweredBy: PoweredByLink | null;
}

export interface PublicLinks {
  storeUrl: string | null;
  portalUrl: string | null;
  salesContactUrl: string | null;
  supportUrl: string | null;
}

export interface CatalogPlan {
  id: string;
  slug: string;
  kind: "license" | "reseller";
  name: string;
  description: string;
  contactSalesOnly: boolean;
  isCalculatorPreset: boolean;
  features: { code: string; label: string }[];
  limits: { code: string; label: string; unit: string | null; value: number }[];
  prices: Partial<Record<Interval, number>>;
  perpetualAmount: number | null;
  perpetualIncludedInstances: number | null;
  defaultInterval: Interval | null;
  defaultInstances: number;
  allowsOffline: boolean;
  offlineMinInterval: Interval | null;
  includedSupportLevel: string | null;
  providerOptions: ProviderOption[];
}

export interface ProviderOption {
  mappingId: string;
  interval: Interval | null;
  perpetual: boolean;
  instances: number;
}

export interface CatalogAddon {
  id: string;
  kind: "limit" | "instances";
  limitKey: string | null;
  label: string;
  unitMonthly: number | null;
  unitOnce: number | null;
  maxUnits: number;
  requiresFeature: string | null;
}

export interface StoreCatalog {
  product: { slug: string; name: string };
  mode: "test" | "live";
  currency: string;
  models: ("plans" | "calculator")[];
  checkoutEnabled: boolean;
  providerCheckoutEnabled: boolean;
  contactSalesEnabled: boolean;
  trialsEnabled: boolean;
  portalEnabled: boolean;
  instancesMax: number;
  intervals: { interval: Interval; months: number; discountPercent: number }[];
  plans: CatalogPlan[];
  calculator: {
    features: { code: string; label: string; monthlyAmount: number }[];
    allFeaturesMonthly: number | null;
  } | null;
  addons: CatalogAddon[];
  supportLevels: { slug: string; rank: number; name: string; channels: string | null; monthlyAmount: number }[];
}

export interface StoreQuote {
  kind: "subscription" | "perpetual";
  currency: string;
  amount: number;
  perMonth?: number;
  perInstance?: number;
  supportPerMonth?: number;
  months?: number;
  discountPercent?: number;
  onceAmount?: number;
  includedInstances?: number;
}

export interface StoreOrder {
  id: string;
  kind: string;
  status: "pending" | "paid" | "expired" | "failed" | "mismatch" | string;
  amount: number;
  currency: string;
  licenseId: string | null;
  instance: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface PaymentLinkView {
  status: "open" | "paid";
  product: { name: string; slug: string };
  customerName: string;
  recipient: string;
  isSignedIn: boolean;
  isRecipient: boolean | null;
  expiresAt: string;
  quote: {
    planName: string;
    term: "subscription" | "fixed" | "perpetual";
    interval: Interval | null;
    amount: number;
    currency: string;
    maxActivations: number | null;
    description: string | null;
    isRenewal: boolean;
  };
}
