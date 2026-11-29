import type { Deps } from "../infra/context.ts";
import { sendTrialNotices } from "./trials.notices.ts";
import { pruneAbuseSignals, pruneTrialRequests } from "./trials.retention.ts";

export const tasks = (deps: Deps) => ({
  "trials.notices": {
    run: async () => {
      await pruneAbuseSignals(deps);
      await pruneTrialRequests(deps);
      return sendTrialNotices(deps);
    },
  },
});
