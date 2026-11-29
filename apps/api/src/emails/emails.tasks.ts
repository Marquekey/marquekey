import { singleConnection } from "@marquekey/db/client";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { readSettings } from "../infra/settings.ts";
import { EMAILS_CHANNEL } from "./emails.queue.ts";
import { purgeOutbox } from "./emails.retention.ts";
import { sendQueuedEmails } from "./emails.send.ts";

export const tasks = (deps: Deps) => ({
  "emails.purge": { run: () => purgeOutbox(deps) },
});

export async function listen(deps: Deps) {
  const connection = singleConnection(deps.config.DATABASE_URL);
  const settings = await readSettings(deps.db, ["emails.sweepSeconds", "emails.socketTimeoutSeconds"]);
  let running: Promise<unknown> = Promise.resolve();
  let isQueued = false;
  const kick = () => {
    if (isQueued) {
      return;
    }
    isQueued = true;
    running = running.then(async () => {
      isQueued = false;
      await sendQueuedEmails(deps).catch((error: unknown) => deps.log("emails.sweep_failed", failureOf(error)));
    });
  };
  const subscription = await connection.listen(EMAILS_CHANNEL, kick);
  const timer = setInterval(kick, settings["emails.sweepSeconds"] * 1000);
  kick();
  return {
    stop: async () => {
      clearInterval(timer);
      await subscription.unlisten();
      await running;
      await connection.end({ timeout: settings["emails.socketTimeoutSeconds"] });
    },
  };
}
