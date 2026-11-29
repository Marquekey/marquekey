import { SETTINGS as activationLinks } from "./activation-links/activation-links.settings.ts";
import { SETTINGS as activations } from "./activations/activations.settings.ts";
import { SETTINGS as airgap } from "./airgap/airgap.settings.ts";
import { SETTINGS as apiKeys } from "./api-keys/api-keys.settings.ts";
import { SETTINGS as artifacts } from "./artifacts/artifacts.settings.ts";
import { SETTINGS as audit } from "./audit/audit.settings.ts";
import { SETTINGS as brands } from "./brands/brands.settings.ts";
import { SETTINGS as breakGlass } from "./break-glass/break-glass.settings.ts";
import { SETTINGS as certificates } from "./certificates/certificates.settings.ts";
import { SETTINGS as chatIntegrations } from "./chat-integrations/chat-integrations.settings.ts";
import { SETTINGS as cli } from "./cli/cli.settings.ts";
import { SETTINGS as cloudData } from "./cloud-data/cloud-data.settings.ts";
import { SETTINGS as cloudKek } from "./cloud-kek/cloud-kek.settings.ts";
import { SETTINGS as cloudPlans } from "./cloud-plans/cloud-plans.settings.ts";
import { SETTINGS as cloudProfile } from "./cloud-profile/cloud-profile.settings.ts";
import { SETTINGS as customers } from "./customers/customers.settings.ts";
import { SETTINGS as devListen } from "./dev-listen/dev-listen.settings.ts";
import { SETTINGS as distribution } from "./distribution/distribution.settings.ts";
import { SETTINGS as domains } from "./domains/domains.settings.ts";
import { SETTINGS as emailTemplates } from "./email-templates/email-templates.settings.ts";
import type { SettingEntry } from "./entries.ts";
import { SETTINGS as environments } from "./environments/environments.settings.ts";
import { SETTINGS as events } from "./events/events.settings.ts";
import { SETTINGS as floating } from "./floating/floating.settings.ts";
import { SETTINGS as gate } from "./gate/gate.settings.ts";
import { SETTINGS as ha } from "./ha/ha.settings.ts";
import { SETTINGS as instance } from "./instance/instance.settings.ts";
import { SETTINGS as instanceBackups } from "./instance-backups/instance-backups.settings.ts";
import { SETTINGS as instanceUpdates } from "./instance-updates/instance-updates.settings.ts";
import { SETTINGS as internal } from "./internal/internal.settings.ts";
import { SETTINGS as invitations } from "./invitations/invitations.settings.ts";
import { SETTINGS as kms } from "./kms/kms.settings.ts";
import { SETTINGS as licenses } from "./licenses/licenses.settings.ts";
import { SETTINGS as locales } from "./locales/locales.settings.ts";
import { SETTINGS as meters } from "./meters/meters.settings.ts";
import { SETTINGS as notifications } from "./notifications/notifications.settings.ts";
import { SETTINGS as onboarding } from "./onboarding/onboarding.settings.ts";
import { SETTINGS as orders } from "./orders/orders.settings.ts";
import { SETTINGS as passkeys } from "./passkeys/passkeys.settings.ts";
import { SETTINGS as paymentLinks } from "./payment-links/payment-links.settings.ts";
import { SETTINGS as plans } from "./plans/plans.settings.ts";
import { SETTINGS as platformTokens } from "./platform-tokens/platform-tokens.settings.ts";
import { SETTINGS as portal } from "./portal/portal.settings.ts";
import { SETTINGS as products } from "./products/products.settings.ts";
import { SETTINGS as providers } from "./providers/providers.settings.ts";
import { SETTINGS as reports } from "./reports/reports.settings.ts";
import { SETTINGS as requestLogs } from "./request-logs/request-logs.settings.ts";
import { SETTINGS as resellers } from "./resellers/resellers.settings.ts";
import { SETTINGS as roles } from "./roles/roles.settings.ts";
import { SETTINGS as salesContacts } from "./sales-contacts/sales-contacts.settings.ts";
import { SETTINGS as scim } from "./scim/scim.settings.ts";
import { SETTINGS as sessions } from "./sessions/sessions.settings.ts";
import { SETTINGS as setup } from "./setup/setup.settings.ts";
import { SETTINGS as siem } from "./siem/siem.settings.ts";
import { SETTINGS as simulator } from "./simulator/simulator.settings.ts";
import { SETTINGS as socialProviders } from "./social-providers/social-providers.settings.ts";
import { SETTINGS as sso } from "./sso/sso.settings.ts";
import { SETTINGS as storageDestinations } from "./storage-destinations/storage-destinations.settings.ts";
import { SETTINGS as storePricing } from "./store-pricing/store-pricing.settings.ts";
import { SETTINGS as storeSettings } from "./store-settings/store-settings.settings.ts";
import { SETTINGS as storeUsers } from "./store-users/store-users.settings.ts";
import { SETTINGS as stripe } from "./stripe/stripe.settings.ts";
import { SETTINGS as subscriptions } from "./subscriptions/subscriptions.settings.ts";
import { SETTINGS as textOverrides } from "./text-overrides/text-overrides.settings.ts";
import { SETTINGS as trials } from "./trials/trials.settings.ts";
import { SETTINGS as trust } from "./trust/trust.settings.ts";
import { SETTINGS as twoFactors } from "./two-factors/two-factors.settings.ts";
import { SETTINGS as usage } from "./usage/usage.settings.ts";
import { SETTINGS as users } from "./users/users.settings.ts";
import { SETTINGS as webhooks } from "./webhooks/webhooks.settings.ts";

export const SETTINGS = {
  ...activationLinks,
  ...activations,
  ...airgap,
  ...apiKeys,
  ...artifacts,
  ...audit,
  ...brands,
  ...breakGlass,
  ...certificates,
  ...chatIntegrations,
  ...cli,
  ...cloudData,
  ...cloudKek,
  ...cloudPlans,
  ...cloudProfile,
  ...customers,
  ...devListen,
  ...distribution,
  ...domains,
  ...emailTemplates,
  ...environments,
  ...events,
  ...floating,
  ...gate,
  ...ha,
  ...instance,
  ...instanceBackups,
  ...instanceUpdates,
  ...internal,
  ...invitations,
  ...kms,
  ...licenses,
  ...locales,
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
  ...webhooks,
} as const satisfies Record<string, SettingEntry>;
