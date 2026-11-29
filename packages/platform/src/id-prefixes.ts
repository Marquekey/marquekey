import { ID_PREFIXES as activationLinks } from "./activation-links/activation-links.ids.ts";
import { ID_PREFIXES as activations } from "./activations/activations.ids.ts";
import { ID_PREFIXES as airgap } from "./airgap/airgap.ids.ts";
import { ID_PREFIXES as apiKeys } from "./api-keys/api-keys.ids.ts";
import { ID_PREFIXES as artifacts } from "./artifacts/artifacts.ids.ts";
import { ID_PREFIXES as audit } from "./audit/audit.ids.ts";
import { ID_PREFIXES as brands } from "./brands/brands.ids.ts";
import { ID_PREFIXES as breakGlass } from "./break-glass/break-glass.ids.ts";
import { ID_PREFIXES as chatIntegrations } from "./chat-integrations/chat-integrations.ids.ts";
import { ID_PREFIXES as cli } from "./cli/cli.ids.ts";
import { ID_PREFIXES as cloudData } from "./cloud-data/cloud-data.ids.ts";
import { ID_PREFIXES as cloudDomains } from "./cloud-domains/cloud-domains.ids.ts";
import { ID_PREFIXES as cloudPlans } from "./cloud-plans/cloud-plans.ids.ts";
import { ID_PREFIXES as cloudVendors } from "./cloud-vendors/cloud-vendors.ids.ts";
import { ID_PREFIXES as customers } from "./customers/customers.ids.ts";
import { ID_PREFIXES as devListen } from "./dev-listen/dev-listen.ids.ts";
import { ID_PREFIXES as distribution } from "./distribution/distribution.ids.ts";
import { ID_PREFIXES as domains } from "./domains/domains.ids.ts";
import { ID_PREFIXES as emailTemplates } from "./email-templates/email-templates.ids.ts";
import { ID_PREFIXES as emissionReports } from "./emission-reports/emission-reports.ids.ts";
import type { IdPrefixEntry } from "./entries.ts";
import { ID_PREFIXES as environments } from "./environments/environments.ids.ts";
import { ID_PREFIXES as floating } from "./floating/floating.ids.ts";
import { ID_PREFIXES as ha } from "./ha/ha.ids.ts";
import { ID_PREFIXES as instance } from "./instance/instance.ids.ts";
import { ID_PREFIXES as instanceBackups } from "./instance-backups/instance-backups.ids.ts";
import { ID_PREFIXES as instanceUpdates } from "./instance-updates/instance-updates.ids.ts";
import { ID_PREFIXES as invitations } from "./invitations/invitations.ids.ts";
import { ID_PREFIXES as kms } from "./kms/kms.ids.ts";
import { ID_PREFIXES as licenseCommercial } from "./license-commercial/license-commercial.ids.ts";
import { ID_PREFIXES as licenses } from "./licenses/licenses.ids.ts";
import { ID_PREFIXES as members } from "./members/members.ids.ts";
import { ID_PREFIXES as meters } from "./meters/meters.ids.ts";
import { ID_PREFIXES as notifications } from "./notifications/notifications.ids.ts";
import { ID_PREFIXES as onboarding } from "./onboarding/onboarding.ids.ts";
import { ID_PREFIXES as orders } from "./orders/orders.ids.ts";
import { ID_PREFIXES as passkeys } from "./passkeys/passkeys.ids.ts";
import { ID_PREFIXES as paymentLinks } from "./payment-links/payment-links.ids.ts";
import { ID_PREFIXES as plans } from "./plans/plans.ids.ts";
import { ID_PREFIXES as platformTokens } from "./platform-tokens/platform-tokens.ids.ts";
import { ID_PREFIXES as portal } from "./portal/portal.ids.ts";
import { ID_PREFIXES as products } from "./products/products.ids.ts";
import { ID_PREFIXES as providers } from "./providers/providers.ids.ts";
import { ID_PREFIXES as reports } from "./reports/reports.ids.ts";
import { ID_PREFIXES as requestLogs } from "./request-logs/request-logs.ids.ts";
import { ID_PREFIXES as resellers } from "./resellers/resellers.ids.ts";
import { ID_PREFIXES as roles } from "./roles/roles.ids.ts";
import { ID_PREFIXES as rootClients } from "./root-clients/root-clients.ids.ts";
import { ID_PREFIXES as salesContacts } from "./sales-contacts/sales-contacts.ids.ts";
import { ID_PREFIXES as scim } from "./scim/scim.ids.ts";
import { ID_PREFIXES as sessions } from "./sessions/sessions.ids.ts";
import { ID_PREFIXES as setup } from "./setup/setup.ids.ts";
import { ID_PREFIXES as siem } from "./siem/siem.ids.ts";
import { ID_PREFIXES as simulator } from "./simulator/simulator.ids.ts";
import { ID_PREFIXES as sso } from "./sso/sso.ids.ts";
import { ID_PREFIXES as storageDestinations } from "./storage-destinations/storage-destinations.ids.ts";
import { ID_PREFIXES as storePricing } from "./store-pricing/store-pricing.ids.ts";
import { ID_PREFIXES as storeSettings } from "./store-settings/store-settings.ids.ts";
import { ID_PREFIXES as storeUsers } from "./store-users/store-users.ids.ts";
import { ID_PREFIXES as stripe } from "./stripe/stripe.ids.ts";
import { ID_PREFIXES as subscriptions } from "./subscriptions/subscriptions.ids.ts";
import { ID_PREFIXES as textOverrides } from "./text-overrides/text-overrides.ids.ts";
import { ID_PREFIXES as trials } from "./trials/trials.ids.ts";
import { ID_PREFIXES as trust } from "./trust/trust.ids.ts";
import { ID_PREFIXES as twoFactors } from "./two-factors/two-factors.ids.ts";
import { ID_PREFIXES as usage } from "./usage/usage.ids.ts";
import { ID_PREFIXES as users } from "./users/users.ids.ts";
import { ID_PREFIXES as webhooks } from "./webhooks/webhooks.ids.ts";

export const ID_PREFIXES = {
  ...activationLinks,
  ...activations,
  ...airgap,
  ...apiKeys,
  ...artifacts,
  ...audit,
  ...brands,
  ...breakGlass,
  ...chatIntegrations,
  ...cli,
  ...cloudData,
  ...cloudDomains,
  ...cloudPlans,
  ...cloudVendors,
  ...customers,
  ...devListen,
  ...distribution,
  ...domains,
  ...emailTemplates,
  ...emissionReports,
  ...environments,
  ...floating,
  ...ha,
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
  ...passkeys,
  ...paymentLinks,
  ...plans,
  ...platformTokens,
  ...portal,
  ...products,
  ...providers,
  ...reports,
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
  ...subscriptions,
  ...textOverrides,
  ...trials,
  ...trust,
  ...twoFactors,
  ...usage,
  ...users,
  ...webhooks,
} as const satisfies Record<string, IdPrefixEntry>;
