import { SCOPES as activations } from "./activations/activations.scopes.ts";
import { SCOPES as artifacts } from "./artifacts/artifacts.scopes.ts";
import { SCOPES as audit } from "./audit/audit.scopes.ts";
import { SCOPES as cloudData } from "./cloud-data/cloud-data.scopes.ts";
import { SCOPES as customers } from "./customers/customers.scopes.ts";
import { SCOPES as distribution } from "./distribution/distribution.scopes.ts";
import type { ScopeEntry } from "./entries.ts";
import { SCOPES as floating } from "./floating/floating.scopes.ts";
import { SCOPES as instance } from "./instance/instance.scopes.ts";
import { SCOPES as licenses } from "./licenses/licenses.scopes.ts";
import { SCOPES as paymentLinks } from "./payment-links/payment-links.scopes.ts";
import { SCOPES as plans } from "./plans/plans.scopes.ts";
import { SCOPES as products } from "./products/products.scopes.ts";
import { SCOPES as reports } from "./reports/reports.scopes.ts";
import { SCOPES as resellers } from "./resellers/resellers.scopes.ts";
import { SCOPES as siem } from "./siem/siem.scopes.ts";
import { SCOPES as storePricing } from "./store-pricing/store-pricing.scopes.ts";
import { SCOPES as trials } from "./trials/trials.scopes.ts";
import { SCOPES as usage } from "./usage/usage.scopes.ts";
import { SCOPES as webhooks } from "./webhooks/webhooks.scopes.ts";

export const SCOPES = {
  ...activations,
  ...artifacts,
  ...audit,
  ...cloudData,
  ...customers,
  ...distribution,
  ...floating,
  ...instance,
  ...licenses,
  ...paymentLinks,
  ...plans,
  ...products,
  ...reports,
  ...resellers,
  ...siem,
  ...storePricing,
  ...trials,
  ...usage,
  ...webhooks,
} as const satisfies Record<string, ScopeEntry>;
