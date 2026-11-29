import { singleConnection } from "@marquekey/db/client";
import type { Deps } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { applyPendingBulks } from "./licenses.bulk.apply.ts";
import { pruneBulkOperations } from "./licenses.bulk.retention.ts";
import { BULK_CHANNEL } from "./licenses.bulk.service.ts";
import { expireLicenses, sendExpiringNotices } from "./licenses.expiry.ts";

export const tasks = (deps: Deps) => ({
  "licenses.expire": {
    run: async () => {
      await pruneBulkOperations(deps);
      return expireLicenses(deps);
    },
  },
  "licenses.expiringNotices": { run: () => sendExpiringNotices(deps) },
  "licenses.bulkApply": { run: () => applyPendingBulks(deps) },
});

export async function listen(deps: Deps) {
  const connection = singleConnection(deps.config.DATABASE_URL);
  let running: Promise<unknown> = Promise.resolve();
  let isQueued = false;
  const kick = () => {
    if (isQueued) {
      return;
    }
    isQueued = true;
    running = running.then(async () => {
      isQueued = false;
      await applyPendingBulks(deps).catch((error: unknown) => deps.log("licenses.bulk_failed", failureOf(error)));
    });
  };
  const subscription = await connection.listen(BULK_CHANNEL, kick);
  return {
    stop: async () => {
      await subscription.unlisten();
      await running;
      await connection.end();
    },
  };
}
