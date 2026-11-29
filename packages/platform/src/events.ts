import { EVENTS as activationLinks } from "./activation-links/activation-links.events.ts";
import { EVENTS as activations } from "./activations/activations.events.ts";
import { EVENTS as airgap } from "./airgap/airgap.events.ts";
import { EVENTS as apiKeys } from "./api-keys/api-keys.events.ts";
import { EVENTS as artifacts } from "./artifacts/artifacts.events.ts";
import { EVENTS as audit } from "./audit/audit.events.ts";
import { EVENTS as authPolicies } from "./auth-policies/auth-policies.events.ts";
import { EVENTS as brands } from "./brands/brands.events.ts";
import { EVENTS as breakGlass } from "./break-glass/break-glass.events.ts";
import { EVENTS as certificates } from "./certificates/certificates.events.ts";
import { EVENTS as chatIntegrations } from "./chat-integrations/chat-integrations.events.ts";
import { EVENTS as cli } from "./cli/cli.events.ts";
import { EVENTS as cloudBilling } from "./cloud-billing/cloud-billing.events.ts";
import { EVENTS as cloudCosts } from "./cloud-costs/cloud-costs.events.ts";
import { EVENTS as cloudData } from "./cloud-data/cloud-data.events.ts";
import { EVENTS as cloudKek } from "./cloud-kek/cloud-kek.events.ts";
import { EVENTS as cloudPlans } from "./cloud-plans/cloud-plans.events.ts";
import { EVENTS as cloudSignup } from "./cloud-signup/cloud-signup.events.ts";
import { EVENTS as cloudVendors } from "./cloud-vendors/cloud-vendors.events.ts";
import { EVENTS as customers } from "./customers/customers.events.ts";
import { EVENTS as devListen } from "./dev-listen/dev-listen.events.ts";
import { EVENTS as distribution } from "./distribution/distribution.events.ts";
import { EVENTS as domains } from "./domains/domains.events.ts";
import { EVENTS as emailTemplates } from "./email-templates/email-templates.events.ts";
import { EVENTS as emissionReports } from "./emission-reports/emission-reports.events.ts";
import type { EventEntry } from "./entries.ts";
import { EVENTS as environments } from "./environments/environments.events.ts";
import { EVENTS as floating } from "./floating/floating.events.ts";
import { EVENTS as gate } from "./gate/gate.events.ts";
import { EVENTS as instance } from "./instance/instance.events.ts";
import { EVENTS as instanceBackups } from "./instance-backups/instance-backups.events.ts";
import { EVENTS as instanceUpdates } from "./instance-updates/instance-updates.events.ts";
import { EVENTS as invitations } from "./invitations/invitations.events.ts";
import { EVENTS as kms } from "./kms/kms.events.ts";
import { EVENTS as licenseCommercial } from "./license-commercial/license-commercial.events.ts";
import { EVENTS as licenses } from "./licenses/licenses.events.ts";
import { EVENTS as members } from "./members/members.events.ts";
import { EVENTS as meters } from "./meters/meters.events.ts";
import { EVENTS as notifications } from "./notifications/notifications.events.ts";
import { EVENTS as onboarding } from "./onboarding/onboarding.events.ts";
import { EVENTS as orders } from "./orders/orders.events.ts";
import { EVENTS as passkeys } from "./passkeys/passkeys.events.ts";
import { EVENTS as paymentLinks } from "./payment-links/payment-links.events.ts";
import { EVENTS as plans } from "./plans/plans.events.ts";
import { EVENTS as platformTokens } from "./platform-tokens/platform-tokens.events.ts";
import { EVENTS as portal } from "./portal/portal.events.ts";
import { EVENTS as privacy } from "./privacy/privacy.events.ts";
import { EVENTS as products } from "./products/products.events.ts";
import { EVENTS as providers } from "./providers/providers.events.ts";
import { EVENTS as reports } from "./reports/reports.events.ts";
import { EVENTS as resellers } from "./resellers/resellers.events.ts";
import { EVENTS as roles } from "./roles/roles.events.ts";
import { EVENTS as salesContacts } from "./sales-contacts/sales-contacts.events.ts";
import { EVENTS as scim } from "./scim/scim.events.ts";
import { EVENTS as sessions } from "./sessions/sessions.events.ts";
import { EVENTS as setup } from "./setup/setup.events.ts";
import { EVENTS as siem } from "./siem/siem.events.ts";
import { EVENTS as simulator } from "./simulator/simulator.events.ts";
import { EVENTS as socialProviders } from "./social-providers/social-providers.events.ts";
import { EVENTS as sso } from "./sso/sso.events.ts";
import { EVENTS as storageDestinations } from "./storage-destinations/storage-destinations.events.ts";
import { EVENTS as storePricing } from "./store-pricing/store-pricing.events.ts";
import { EVENTS as storeSettings } from "./store-settings/store-settings.events.ts";
import { EVENTS as storeUsers } from "./store-users/store-users.events.ts";
import { EVENTS as stripe } from "./stripe/stripe.events.ts";
import { EVENTS as subscriptions } from "./subscriptions/subscriptions.events.ts";
import { EVENTS as textOverrides } from "./text-overrides/text-overrides.events.ts";
import { EVENTS as trials } from "./trials/trials.events.ts";
import { EVENTS as trust } from "./trust/trust.events.ts";
import { EVENTS as twoFactors } from "./two-factors/two-factors.events.ts";
import { EVENTS as usage } from "./usage/usage.events.ts";
import { EVENTS as users } from "./users/users.events.ts";
import { EVENTS as vendors } from "./vendors/vendors.events.ts";
import { EVENTS as webhooks } from "./webhooks/webhooks.events.ts";

export const EVENTS = {
  ...activationLinks,
  ...activations,
  ...airgap,
  ...apiKeys,
  ...artifacts,
  ...audit,
  ...authPolicies,
  ...brands,
  ...breakGlass,
  ...certificates,
  ...chatIntegrations,
  ...cli,
  ...cloudBilling,
  ...cloudCosts,
  ...cloudData,
  ...cloudKek,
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
  ...passkeys,
  ...paymentLinks,
  ...plans,
  ...platformTokens,
  ...portal,
  ...privacy,
  ...products,
  ...providers,
  ...reports,
  ...resellers,
  ...roles,
  ...salesContacts,
  ...scim,
  ...sessions,
  ...setup,
  ...siem,
  ...simulator,
  ...socialProviders,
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
  ...vendors,
  ...webhooks,
} as const satisfies Record<string, EventEntry>;
