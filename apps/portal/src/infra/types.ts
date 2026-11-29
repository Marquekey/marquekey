import type { PoweredByLink } from "@marquekey/ui/powered-by.tsx";

export type Interval = "P1M" | "P3M" | "P6M" | "P1Y";
type Term = "fixed" | "subscription" | "perpetual" | "trial";

export interface PortalAccount {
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

interface SubscriptionView {
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  lastPaymentError: string | null;
  lastPaymentFailedAt: string | null;
}

export interface PortalLicense {
  id: string;
  product: { id: string; slug: string; name: string };
  customer: { id: string; name: string };
  planName: string;
  storePlanId: string | null;
  term: Term;
  status: "active" | "suspended" | "revoked";
  keyPrefix: string | null;
  maxActivations: number;
  scheduledMaxActivations: number | null;
  paidThroughAt: string | null;
  contractEndsAt: string | null;
  channel: "store" | "sales" | "trial" | "provider";
  interval: Interval | null;
  priceAmount: number | null;
  currency: string;
  supportLevel: string;
  supportAmount: number;
  subscription: SubscriptionView | null;
  supportSubscription: SubscriptionView | null;
  scheduledChange: {
    effectiveAt: string;
    instances: number;
    storePlanId: string | null;
    interval: string | null;
    supportLevel: string;
  } | null;
  isManager: boolean;
  canChange: boolean;
  canAddSupport: boolean;
  canExtend: boolean;
  canRenew: boolean;
  canUpgrade: boolean;
  canCreateActivationLink: boolean;
  canManageBilling: boolean;
  canUploadOffline: boolean;
  canActivateOffline: boolean;
  canDeactivateOffline: boolean;
  canDownloadBundle: boolean;
  canDownload: boolean;
}

export interface PortalLicenseDetail extends PortalLicense {
  placesInUse: number;
  features: { code: string; label: string }[];
  limits: { code: string; label: string; unit: string | null; max: number }[];
  usage: { from: string; to: string; current: Record<string, number>; maxObserved: Record<string, number> } | null;
}

export interface PortalActivation {
  id: string;
  licenseId: string;
  status: "active" | "deactivated";
  hostname: string | null;
  version: string | null;
  isOffline: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  documentExpiresAt: string | null;
  deactivatedAt: string | null;
  holdsPlace: boolean;
  usage: Record<string, number> | null;
  usageReportedAt: string | null;
}

export interface PortalRelease {
  id: string;
  name: string;
  slug: string;
  channel: string;
  version: string;
  notesMd: string;
  publishedAt: string | null;
  files: { id: string; platform: string; filename: string; size: number; sha256: string }[];
}

export interface PortalInvoice {
  id: string;
  number: string | null;
  status: string | null;
  amount: number;
  currency: string;
  createdAt: string;
  hostedUrl: string | null;
  pdfUrl: string | null;
}

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export interface ChangePreview {
  direction: "up" | "down";
  amountDueNow: number;
  newIntervalAmount: number;
  currency: string;
  effectiveAt: string;
  nextRenewalAt: string;
}

export interface ChangeOptions {
  currency: string;
  instancesMax: number;
  intervals: { interval: Interval; months: number; discountPercent: number }[];
  supportLevels: { slug: string; rank: number; name: string; channels: string | null; monthlyAmount: number }[];
  perpetualAddons: { id: string; label: string; unitOnce: number; maxUnits: number; units: number }[];
}

export interface OfflineAnswer {
  kind: "activation" | "refresh" | "deactivation";
  activationId: string | null;
  bundle: string | null;
  renewAfter: string | null;
}

export interface OwnTrial {
  id: string;
  licenseId: string;
  endsAt: string;
  convertedAt: string | null;
  selfExtendedAt: string | null;
  extensionDays: number;
  canExtend: boolean;
}

export interface PortalUsagePeriod {
  id: string;
  meterKey: string;
  meterLabel: string;
  unitLabel: string | null;
  startsAt: string;
  endsAt: string;
  status: string;
  daily: Record<string, number>;
  observedMax: number;
  billedValue: number;
  estimated: boolean;
  included: number;
  prepaidQuantity: number;
  overageUnits: number;
  charge: number | null;
  currency: string;
  isDisputed: boolean;
  isDisputeResolved: boolean;
  canDispute: boolean;
  invoices: { stripeInvoiceId: string; amount: number }[];
}

export interface PortalUsage {
  isShown: boolean;
  canPreviewCharge: boolean;
  isManager: boolean;
  offlinePolicy: "carry_last" | "skip";
  current: PortalUsagePeriod[];
  previous: PortalUsagePeriod[];
}

export interface PortalReseller {
  id: string;
  name: string;
  topology: "tenant" | "server";
  status: "pending_certificate" | "active" | "suspended" | "ended";
  product: { id: string; slug: string; name: string };
  planName: string | null;
  certificate: { kid: string; status: string; exp: string | null } | null;
  subscription: { status: string; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean } | null;
  cutoffAt: string | null;
  canUploadRequest: boolean;
  canManageBilling: boolean;
}
