import { singleConnection } from "@marquekey/db/client";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { sweepWebhooks } from "./webhooks.deliver.ts";
import { clearExpiredPreviousSecrets, purgeWebhookDeliveries } from "./webhooks.retention.ts";
import { WEBHOOKS_CHANNEL } from "./webhooks.service.ts";

export const tasks = (deps: Deps) => ({
  "webhooks.deliver": { run: () => sweepWebhooks(deps) },
  "webhooks.purge": {
    run: async () => {
      await clearExpiredPreviousSecrets(deps);
      return purgeWebhookDeliveries(deps);
    },
  },
});

export async function listen(deps: Deps) {
  const connection = singleConnection(deps.config.DATABASE_URL);
  const { "webhooks.timeoutSeconds": timeout } = await readSettings(deps.db, ["webhooks.timeoutSeconds"]);
  let running: Promise<unknown> = Promise.resolve();
  let isQueued = false;
  const kick = () => {
    if (isQueued) {
      return;
    }
    isQueued = true;
    running = running.then(async () => {
      isQueued = false;
      await sweepWebhooks(deps).catch((error: unknown) => deps.log("webhooks.sweep_failed", failureOf(error)));
    });
  };
  const subscription = await connection.listen(WEBHOOKS_CHANNEL, kick);
  return {
    stop: async () => {
      await subscription.unlisten();
      await running;
      await connection.end({ timeout });
    },
  };
}
