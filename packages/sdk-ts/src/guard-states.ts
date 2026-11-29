import { DOCUMENT_GRACE, DOCUMENT_LIFE } from "./testing/fixtures.ts";
import { failureOf, type SdkHarness } from "./testing/harness.ts";
import type { LoadOptions } from "./types.ts";

export const STATES = ["valid", "grace", "expired", "unlicensed", "paused"] as const;
export type GuardState = (typeof STATES)[number];

export async function licenseIn(sdk: SdkHarness, state: GuardState, options: Partial<LoadOptions> = {}) {
  if (state === "unlicensed") {
    return sdk.load(options);
  }
  const license = await sdk.activated(undefined, options);
  if (state === "grace") {
    sdk.advance(DOCUMENT_LIFE);
  } else if (state === "expired") {
    sdk.advance(DOCUMENT_LIFE + DOCUMENT_GRACE);
  } else if (state === "paused") {
    await license.markRestored();
    await failureOf(() => license.refresh());
  }
  return license;
}

export const UPGRADE_URL = "https://acme.test/upgrade";
