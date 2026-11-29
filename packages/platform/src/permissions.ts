import { PERMISSIONS as apiKeys } from "./api-keys/api-keys.permissions.ts";
import { PERMISSIONS as artifacts } from "./artifacts/artifacts.permissions.ts";
import { PERMISSIONS as audit } from "./audit/audit.permissions.ts";
import { PERMISSIONS as brands } from "./brands/brands.permissions.ts";
import { PERMISSIONS as chatIntegrations } from "./chat-integrations/chat-integrations.permissions.ts";
import { PERMISSIONS as cli } from "./cli/cli.permissions.ts";
import { PERMISSIONS as cloudBilling } from "./cloud-billing/cloud-billing.permissions.ts";
import { PERMISSIONS as cloudData } from "./cloud-data/cloud-data.permissions.ts";
import { PERMISSIONS as cloudVendors } from "./cloud-vendors/cloud-vendors.permissions.ts";
import { PERMISSIONS as customers } from "./customers/customers.permissions.ts";
import { PERMISSIONS as distribution } from "./distribution/distribution.permissions.ts";
import { PERMISSIONS as domains } from "./domains/domains.permissions.ts";
import { PERMISSIONS as emissionReports } from "./emission-reports/emission-reports.permissions.ts";
import type { PermissionEntry } from "./entries.ts";
import { PERMISSIONS as instance } from "./instance/instance.permissions.ts";
import { PERMISSIONS as licenses } from "./licenses/licenses.permissions.ts";
import { PERMISSIONS as members } from "./members/members.permissions.ts";
import { PERMISSIONS as notifications } from "./notifications/notifications.permissions.ts";
import { PERMISSIONS as onboarding } from "./onboarding/onboarding.permissions.ts";
import { PERMISSIONS as paymentLinks } from "./payment-links/payment-links.permissions.ts";
import { PERMISSIONS as plans } from "./plans/plans.permissions.ts";
import { PERMISSIONS as privacy } from "./privacy/privacy.permissions.ts";
import { PERMISSIONS as products } from "./products/products.permissions.ts";
import { PERMISSIONS as providers } from "./providers/providers.permissions.ts";
import { PERMISSIONS as reports } from "./reports/reports.permissions.ts";
import { PERMISSIONS as requestLogs } from "./request-logs/request-logs.permissions.ts";
import { PERMISSIONS as resellers } from "./resellers/resellers.permissions.ts";
import { PERMISSIONS as roles } from "./roles/roles.permissions.ts";
import { PERMISSIONS as salesContacts } from "./sales-contacts/sales-contacts.permissions.ts";
import { PERMISSIONS as scim } from "./scim/scim.permissions.ts";
import { PERMISSIONS as siem } from "./siem/siem.permissions.ts";
import { PERMISSIONS as simulator } from "./simulator/simulator.permissions.ts";
import { PERMISSIONS as sso } from "./sso/sso.permissions.ts";
import { PERMISSIONS as storePricing } from "./store-pricing/store-pricing.permissions.ts";
import { PERMISSIONS as stripe } from "./stripe/stripe.permissions.ts";
import { PERMISSIONS as trust } from "./trust/trust.permissions.ts";
import { PERMISSIONS as vendors } from "./vendors/vendors.permissions.ts";
import { PERMISSIONS as webhooks } from "./webhooks/webhooks.permissions.ts";

export const PERMISSIONS = {
  ...apiKeys,
  ...artifacts,
  ...audit,
  ...brands,
  ...chatIntegrations,
  ...cli,
  ...cloudBilling,
  ...cloudData,
  ...cloudVendors,
  ...customers,
  ...distribution,
  ...domains,
  ...emissionReports,
  ...instance,
  ...licenses,
  ...members,
  ...notifications,
  ...onboarding,
  ...paymentLinks,
  ...plans,
  ...privacy,
  ...products,
  ...providers,
  ...reports,
  ...requestLogs,
  ...resellers,
  ...roles,
  ...salesContacts,
  ...scim,
  ...siem,
  ...simulator,
  ...sso,
  ...storePricing,
  ...stripe,
  ...trust,
  ...vendors,
  ...webhooks,
} as const satisfies Record<string, PermissionEntry>;
