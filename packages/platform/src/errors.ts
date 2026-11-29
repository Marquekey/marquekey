import { ERRORS as activationLinks } from "./activation-links/activation-links.errors.ts";
import { ERRORS as activations } from "./activations/activations.errors.ts";
import { ERRORS as airgap } from "./airgap/airgap.errors.ts";
import { ERRORS as apiKeys } from "./api-keys/api-keys.errors.ts";
import { ERRORS as artifacts } from "./artifacts/artifacts.errors.ts";
import { ERRORS as brands } from "./brands/brands.errors.ts";
import { ERRORS as chatIntegrations } from "./chat-integrations/chat-integrations.errors.ts";
import { ERRORS as cli } from "./cli/cli.errors.ts";
import { ERRORS as cloudBilling } from "./cloud-billing/cloud-billing.errors.ts";
import { ERRORS as cloudData } from "./cloud-data/cloud-data.errors.ts";
import { ERRORS as cloudPlans } from "./cloud-plans/cloud-plans.errors.ts";
import { ERRORS as cloudSignup } from "./cloud-signup/cloud-signup.errors.ts";
import { ERRORS as cloudVendors } from "./cloud-vendors/cloud-vendors.errors.ts";
import { ERRORS as customers } from "./customers/customers.errors.ts";
import { ERRORS as devListen } from "./dev-listen/dev-listen.errors.ts";
import { ERRORS as distribution } from "./distribution/distribution.errors.ts";
import { ERRORS as domains } from "./domains/domains.errors.ts";
import { ERRORS as emailTemplates } from "./email-templates/email-templates.errors.ts";
import { ERRORS as emissionReports } from "./emission-reports/emission-reports.errors.ts";
import type { ErrorEntry } from "./entries.ts";
import { ERRORS as environments } from "./environments/environments.errors.ts";
import { ERRORS as floating } from "./floating/floating.errors.ts";
import { ERRORS as gate } from "./gate/gate.errors.ts";
import { ERRORS as instance } from "./instance/instance.errors.ts";
import { ERRORS as instanceBackups } from "./instance-backups/instance-backups.errors.ts";
import { ERRORS as instanceUpdates } from "./instance-updates/instance-updates.errors.ts";
import { ERRORS as invitations } from "./invitations/invitations.errors.ts";
import { ERRORS as kms } from "./kms/kms.errors.ts";
import { ERRORS as licenseCommercial } from "./license-commercial/license-commercial.errors.ts";
import { ERRORS as licenses } from "./licenses/licenses.errors.ts";
import { ERRORS as members } from "./members/members.errors.ts";
import { ERRORS as meters } from "./meters/meters.errors.ts";
import { ERRORS as notifications } from "./notifications/notifications.errors.ts";
import { ERRORS as onboarding } from "./onboarding/onboarding.errors.ts";
import { ERRORS as orders } from "./orders/orders.errors.ts";
import { ERRORS as paymentLinks } from "./payment-links/payment-links.errors.ts";
import { ERRORS as plans } from "./plans/plans.errors.ts";
import { ERRORS as portal } from "./portal/portal.errors.ts";
import { ERRORS as products } from "./products/products.errors.ts";
import { ERRORS as providers } from "./providers/providers.errors.ts";
import { ERRORS as requestLogs } from "./request-logs/request-logs.errors.ts";
import { ERRORS as resellers } from "./resellers/resellers.errors.ts";
import { ERRORS as roles } from "./roles/roles.errors.ts";
import { ERRORS as rootClients } from "./root-clients/root-clients.errors.ts";
import { ERRORS as salesContacts } from "./sales-contacts/sales-contacts.errors.ts";
import { ERRORS as scim } from "./scim/scim.errors.ts";
import { ERRORS as sessions } from "./sessions/sessions.errors.ts";
import { ERRORS as setup } from "./setup/setup.errors.ts";
import { ERRORS as siem } from "./siem/siem.errors.ts";
import { ERRORS as simulator } from "./simulator/simulator.errors.ts";
import { ERRORS as sso } from "./sso/sso.errors.ts";
import { ERRORS as storageDestinations } from "./storage-destinations/storage-destinations.errors.ts";
import { ERRORS as storePricing } from "./store-pricing/store-pricing.errors.ts";
import { ERRORS as storeSettings } from "./store-settings/store-settings.errors.ts";
import { ERRORS as storeUsers } from "./store-users/store-users.errors.ts";
import { ERRORS as stripe } from "./stripe/stripe.errors.ts";
import { ERRORS as trials } from "./trials/trials.errors.ts";
import { ERRORS as trust } from "./trust/trust.errors.ts";
import { ERRORS as vendors } from "./vendors/vendors.errors.ts";
import { ERRORS as webhooks } from "./webhooks/webhooks.errors.ts";

export const ERRORS = {
  ...activationLinks,
  ...activations,
  ...airgap,
  ...apiKeys,
  ...artifacts,
  ...brands,
  ...chatIntegrations,
  ...cli,
  ...cloudBilling,
  ...cloudData,
  ...cloudPlans,
  ...cloudSignup,
  ...cloudVendors,
  ...customers,
  ...devListen,
  ...distribution,
  ...domains,
  ...emailTemplates,
  ...emissionReports,
  ...environments,
  ...floating,
  ...gate,
  ...instance,
  ...instanceBackups,
  ...instanceUpdates,
  ...invitations,
  ...kms,
  ...licenseCommercial,
  ...licenses,
  ...members,
  ...meters,
  ...notifications,
  ...onboarding,
  ...orders,
  ...paymentLinks,
  ...plans,
  ...portal,
  ...products,
  ...providers,
  ...requestLogs,
  ...resellers,
  ...roles,
  ...rootClients,
  ...salesContacts,
  ...scim,
  ...sessions,
  ...setup,
  ...siem,
  ...simulator,
  ...sso,
  ...storageDestinations,
  ...storePricing,
  ...storeSettings,
  ...storeUsers,
  ...stripe,
  ...trials,
  ...trust,
  ...vendors,
  ...webhooks,
} as const satisfies Record<string, ErrorEntry>;
