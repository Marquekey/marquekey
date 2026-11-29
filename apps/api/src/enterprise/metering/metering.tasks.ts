import type { Deps } from "../../infra/context.ts";
import { withVendor } from "../../infra/db.ts";
import { vendorsWithPeriods } from "../../usage/usage.rollup.ts";
import { billClaimedPeriods } from "./metering.close.ts";
import { sendUsagePreviews } from "./metering.preview.ts";
import { retryMeterItemRemovals } from "./metering.subscription.ts";

async function sendPreviews(deps: Deps): Promise<number> {
  let sent = 0;
  for (const vendorId of await vendorsWithPeriods(deps.db, ["open"])) {
    sent += await sendUsagePreviews(await withVendor(deps, vendorId), vendorId);
  }
  return sent;
}

export async function closeClaimedPeriods(deps: Deps): Promise<number> {
  let invoiced = 0;
  for (const vendorId of await vendorsWithPeriods(deps.db, ["billing"])) {
    invoiced += await billClaimedPeriods(await withVendor(deps, vendorId), vendorId);
  }
  return invoiced;
}

export const tasks = (deps: Deps) => ({
  "usage.preview.send": { run: () => sendPreviews(deps) },
  "usage.periods.close": {
    run: async () => (await closeClaimedPeriods(deps)) + (await retryMeterItemRemovals(deps)),
  },
});
