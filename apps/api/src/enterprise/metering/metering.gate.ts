import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import type { Deps } from "../../infra/context.ts";

export async function isMeteringLicensed(deps: Deps, vendorId: string): Promise<boolean> {
  return (await capabilityStatus(deps, "usage.metering", vendorId)) === "enabled";
}
