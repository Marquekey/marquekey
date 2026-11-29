import { SECONDS } from "@marquekey/platform/time";
import { capabilityStatus } from "../../capabilities/capabilities.service.ts";
import { readVendorSettings } from "../../infra/settings.ts";

type LifeDeps = Parameters<typeof capabilityStatus>[0];

export async function offlineCeilingSeconds(deps: LifeDeps, vendorId: string): Promise<number> {
  const settings = await readVendorSettings(deps.db, vendorId, [
    "issuer.maxDocumentDays",
    "airgapped.documentMaxSeconds",
  ]);
  const community = settings["issuer.maxDocumentDays"] * SECONDS.day;
  const extended = settings["airgapped.documentMaxSeconds"];
  if (extended <= community) {
    return community;
  }
  return (await capabilityStatus(deps, "activations.airgapped", vendorId)) === "enabled" ? extended : community;
}

export async function offlineLifeSeconds(deps: LifeDeps, vendorId: string, lifeSeconds: number): Promise<number> {
  return Math.min(lifeSeconds, await offlineCeilingSeconds(deps, vendorId));
}
