import type { CapabilityEntry } from "./entries.ts";
import { CAPABILITIES as gate } from "./gate/gate.capabilities.ts";

export const CAPABILITIES = {
  ...gate,
} as const satisfies Record<string, CapabilityEntry>;
