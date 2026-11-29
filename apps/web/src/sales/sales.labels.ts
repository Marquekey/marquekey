import { useLingui } from "@lingui/react/macro";
import type { Missing, SaleMode, Switch } from "./sales.queries.ts";

export function useSalesLabels() {
  const { t } = useLingui();
  return {
    mode: {
      sales_led: {
        title: t`Sales-led`,
        text: t`You quote each customer. Turns on the portal, payment links and Contact sales; the store, checkout and trials stay off.`,
      },
      self_service: {
        title: t`Self-service`,
        text: t`Customers buy by themselves. Turns on the store, checkout, trials and the portal.`,
      },
      hybrid: {
        title: t`Hybrid`,
        text: t`The store sells, and large deals go through Contact sales. Turns on the store, checkout, trials, the portal and Contact sales.`,
      },
    } satisfies Record<SaleMode, { title: string; text: string }>,
    switches: {
      storeEnabled: {
        title: t`Client Store`,
        requirement: t`Needs at least one published preset with a price. With checkout on, it also needs Stripe in this mode.`,
      },
      checkoutEnabled: { title: t`Checkout`, requirement: t`Needs Stripe connected and active in this mode.` },
      trialsEnabled: { title: t`Trials`, requirement: t`Needs a trial plan and the number of trial days.` },
      portalEnabled: { title: t`Client Portal`, requirement: t`No requirements.` },
      portalOfflineEnabled: {
        title: t`Offline activation in the portal`,
        requirement: t`Needs the Client Portal on.`,
      },
      portalDownloadsEnabled: { title: t`Downloads in the portal`, requirement: t`Needs the Client Portal on.` },
      contactSalesEnabled: {
        title: t`Contact sales`,
        requirement: t`Needs a destination: an email address or a chat integration.`,
      },
      paymentLinksEnabled: { title: t`Payment links`, requirement: t`Needs Stripe connected and active in this mode.` },
    } satisfies Record<Switch, { title: string; requirement: string }>,
    missing: {
      published_plan: t`Publish a preset with a price`,
      stripe_connection: t`Connect Stripe in this mode`,
      trial_plan: t`Set a trial plan and the trial days`,
      portal: t`Turn on the Client Portal`,
      contact_destination: t`Add a Contact sales email or chat integration`,
      went_live: t`Go live with this product`,
      stripe_emails_confirmation: t`Confirm that Stripe emails and retries are set up`,
      external_payment_source: t`Turn off the external payment source of this product, or keep Stripe checkout off`,
    } satisfies Record<Missing, string>,
  };
}
