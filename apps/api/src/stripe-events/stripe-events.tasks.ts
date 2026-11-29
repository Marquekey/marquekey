import { singleConnection } from "@marquekey/db/client";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { STRIPE_CANCEL_CHANNEL } from "../licenses/licenses.stripe-cancel.ts";
import { sendSubscriptionEndingNotices } from "../subscriptions/subscriptions.notices.ts";
import { SYNC_CHANNEL } from "../subscriptions/subscriptions.service.ts";
import { runDueCancellations } from "./stripe-events.cancels.ts";
import { retryDuplicateRefunds } from "./stripe-events.links.ts";
import { reconcileOrders } from "./stripe-events.reconcile.ts";
import { purgeStripeEvents, runDueSyncs, sweepSubscriptions } from "./stripe-events.sync.ts";

export const tasks = (deps: Deps) => ({
  "subscriptions.sync.run": { run: () => runDueSyncs(deps) },
  "subscriptions.stripeCancel.run": { run: () => runDueCancellations(deps) },
  "orders.reconcile": { run: () => reconcileOrders(deps) },
  "subscriptions.sweep": { run: () => sweepSubscriptions(deps) },
  "subscriptions.endingNotices": { run: () => sendSubscriptionEndingNotices(deps) },
  "stripeEvents.purge": { run: () => purgeStripeEvents(deps) },
  "paymentLinks.refundDuplicates": { run: () => retryDuplicateRefunds(deps) },
});

export async function listen(deps: Deps) {
  const connection = singleConnection(deps.config.DATABASE_URL);
  let running: Promise<unknown> = Promise.resolve();
  const queued = new Set<string>();
  const kickOf = (name: string, run: () => Promise<unknown>) => () => {
    if (queued.has(name)) {
      return;
    }
    queued.add(name);
    running = running.then(async () => {
      queued.delete(name);
      await run().catch((error: unknown) => deps.log(`${name}_failed`, failureOf(error)));
    });
  };
  const subscription = await connection.listen(
    SYNC_CHANNEL,
    kickOf("subscriptions.sync_run", () => runDueSyncs(deps)),
  );
  const cancels = await connection.listen(
    STRIPE_CANCEL_CHANNEL,
    kickOf("subscriptions.stripe_cancel_run", () => runDueCancellations(deps)),
  );
  return {
    stop: async () => {
      await subscription.unlisten();
      await cancels.unlisten();
      await running;
      await connection.end();
    },
  };
}
