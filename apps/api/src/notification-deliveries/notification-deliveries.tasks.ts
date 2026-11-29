import type { Deps } from "../infra/context.ts";
import { cleanupNotificationHistory } from "../notifications/notifications.service.ts";
import { cleanupEmailDeliveries, sendDueDeliveries } from "./notification-deliveries.email.ts";
import { fanOutPendingEvents } from "./notification-deliveries.fanout.ts";

export const tasks = (deps: Deps) => ({
  "notifications.fanout": { run: () => fanOutPendingEvents(deps) },
  "notifications.deliver": { run: () => sendDueDeliveries(deps) },
  "notifications.purge": {
    run: async () => {
      await cleanupNotificationHistory(deps);
      await cleanupEmailDeliveries(deps);
    },
  },
});
