import { NOTICES as activations } from "./activations/activations.notices.ts";
import { NOTICES as brands } from "./brands/brands.notices.ts";
import { NOTICES as breakGlass } from "./break-glass/break-glass.notices.ts";
import { NOTICES as certificates } from "./certificates/certificates.notices.ts";
import { NOTICES as chatIntegrations } from "./chat-integrations/chat-integrations.notices.ts";
import { NOTICES as cloudPlans } from "./cloud-plans/cloud-plans.notices.ts";
import { NOTICES as cloudVendors } from "./cloud-vendors/cloud-vendors.notices.ts";
import { NOTICES as emissionReports } from "./emission-reports/emission-reports.notices.ts";
import type { NoticeEntry } from "./entries.ts";
import { NOTICES as instanceBackups } from "./instance-backups/instance-backups.notices.ts";
import { NOTICES as instanceUpdates } from "./instance-updates/instance-updates.notices.ts";
import { NOTICES as kms } from "./kms/kms.notices.ts";
import { NOTICES as licenses } from "./licenses/licenses.notices.ts";
import { NOTICES as meters } from "./meters/meters.notices.ts";
import { NOTICES as orders } from "./orders/orders.notices.ts";
import { NOTICES as paymentLinks } from "./payment-links/payment-links.notices.ts";
import { NOTICES as products } from "./products/products.notices.ts";
import { NOTICES as providers } from "./providers/providers.notices.ts";
import { NOTICES as salesContacts } from "./sales-contacts/sales-contacts.notices.ts";
import { NOTICES as siem } from "./siem/siem.notices.ts";
import { NOTICES as stripe } from "./stripe/stripe.notices.ts";
import { NOTICES as subscriptions } from "./subscriptions/subscriptions.notices.ts";
import { NOTICES as trials } from "./trials/trials.notices.ts";
import { NOTICES as trust } from "./trust/trust.notices.ts";
import { NOTICES as twoFactors } from "./two-factors/two-factors.notices.ts";
import { NOTICES as usage } from "./usage/usage.notices.ts";
import { NOTICES as webhooks } from "./webhooks/webhooks.notices.ts";

export const NOTICES = {
  ...activations,
  ...brands,
  ...breakGlass,
  ...certificates,
  ...chatIntegrations,
  ...cloudPlans,
  ...cloudVendors,
  ...emissionReports,
  ...instanceBackups,
  ...instanceUpdates,
  ...kms,
  ...licenses,
  ...meters,
  ...orders,
  ...paymentLinks,
  ...products,
  ...providers,
  ...salesContacts,
  ...siem,
  ...stripe,
  ...subscriptions,
  ...trials,
  ...trust,
  ...twoFactors,
  ...usage,
  ...webhooks,
} as const satisfies Record<string, NoticeEntry>;
