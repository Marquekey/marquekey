import type { Deps } from "../infra/context.ts";
import { sendTrialNotices } from "./trials.notices.ts";
import { pruneAbuseSignals } from "./trials.retention.ts";

export const tasks = (deps: Deps) => ({
  "trials.notices": {
    run: async () => {
      await pruneAbuseSignals(deps);
      return sendTrialNotices(deps);
    },
  },
});
