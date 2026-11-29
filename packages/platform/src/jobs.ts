import { JOBS as activations } from "./activations/activations.jobs.ts";
import { JOBS as artifacts } from "./artifacts/artifacts.jobs.ts";
import { JOBS as audit } from "./audit/audit.jobs.ts";
import { JOBS as brands } from "./brands/brands.jobs.ts";
import { JOBS as certificates } from "./certificates/certificates.jobs.ts";
import { JOBS as chatIntegrations } from "./chat-integrations/chat-integrations.jobs.ts";
import { JOBS as cli } from "./cli/cli.jobs.ts";
import { JOBS as cloudBilling } from "./cloud-billing/cloud-billing.jobs.ts";
import { JOBS as cloudData } from "./cloud-data/cloud-data.jobs.ts";
import { JOBS as cloudKek } from "./cloud-kek/cloud-kek.jobs.ts";
import { JOBS as cloudPlans } from "./cloud-plans/cloud-plans.jobs.ts";
import { JOBS as cloudSignup } from "./cloud-signup/cloud-signup.jobs.ts";
import { JOBS as devListen } from "./dev-listen/dev-listen.jobs.ts";
import { JOBS as distribution } from "./distribution/distribution.jobs.ts";
import { JOBS as emailTemplates } from "./email-templates/email-templates.jobs.ts";
import { JOBS as emissionReports } from "./emission-reports/emission-reports.jobs.ts";
import type { JobEntry } from "./entries.ts";
import { JOBS as events } from "./events/events.jobs.ts";
import { JOBS as floating } from "./floating/floating.jobs.ts";
import { JOBS as gate } from "./gate/gate.jobs.ts";
import { JOBS as instance } from "./instance/instance.jobs.ts";
import { JOBS as instanceBackups } from "./instance-backups/instance-backups.jobs.ts";
import { JOBS as instanceUpdates } from "./instance-updates/instance-updates.jobs.ts";
import { JOBS as licenses } from "./licenses/licenses.jobs.ts";
import { JOBS as notifications } from "./notifications/notifications.jobs.ts";
import { JOBS as orders } from "./orders/orders.jobs.ts";
import { JOBS as paymentLinks } from "./payment-links/payment-links.jobs.ts";
import { JOBS as products } from "./products/products.jobs.ts";
import { JOBS as providers } from "./providers/providers.jobs.ts";
import { JOBS as reports } from "./reports/reports.jobs.ts";
import { JOBS as requestLogs } from "./request-logs/request-logs.jobs.ts";
import { JOBS as resellers } from "./resellers/resellers.jobs.ts";
import { JOBS as sessions } from "./sessions/sessions.jobs.ts";
import { JOBS as siem } from "./siem/siem.jobs.ts";
import { JOBS as simulator } from "./simulator/simulator.jobs.ts";
import { JOBS as sso } from "./sso/sso.jobs.ts";
import { JOBS as storeUsers } from "./store-users/store-users.jobs.ts";
import { JOBS as subscriptions } from "./subscriptions/subscriptions.jobs.ts";
import { JOBS as trials } from "./trials/trials.jobs.ts";
import { JOBS as trust } from "./trust/trust.jobs.ts";
import { JOBS as usage } from "./usage/usage.jobs.ts";
import { JOBS as vendors } from "./vendors/vendors.jobs.ts";
import { JOBS as webhooks } from "./webhooks/webhooks.jobs.ts";

export const JOBS = {
  ...activations,
  ...artifacts,
  ...audit,
  ...brands,
  ...certificates,
  ...chatIntegrations,
  ...cli,
  ...cloudBilling,
  ...cloudData,
  ...cloudKek,
  ...cloudPlans,
  ...cloudSignup,
  ...devListen,
  ...distribution,
  ...emailTemplates,
  ...emissionReports,
  ...events,
  ...floating,
  ...gate,
  ...instance,
  ...instanceBackups,
  ...instanceUpdates,
  ...licenses,
  ...notifications,
  ...orders,
  ...paymentLinks,
  ...products,
  ...providers,
  ...reports,
  ...requestLogs,
  ...resellers,
  ...sessions,
  ...siem,
  ...simulator,
  ...sso,
  ...storeUsers,
  ...subscriptions,
  ...trials,
  ...trust,
  ...usage,
  ...vendors,
  ...webhooks,
} as const satisfies Record<string, JobEntry>;
