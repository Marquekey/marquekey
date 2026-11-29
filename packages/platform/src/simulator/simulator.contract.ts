import { z } from "zod";

export const SIMULATOR_SCENARIOS = ["activate", "steady", "offline", "server_down"] as const;
export type SimulatorScenario = (typeof SIMULATOR_SCENARIOS)[number];

export const SIMULATOR_STATUSES = ["queued", "running", "completed", "cancelled", "failed"] as const;
export type SimulatorStatus = (typeof SIMULATOR_STATUSES)[number];

export const OPEN_SIMULATOR_STATUSES = ["queued", "running"] as const;

export const USAGE_PROFILE_PATTERN = /^(constant|growing|spikes|(silent-after|offline-every):([1-9][0-9]{0,2}))$/;
export const usageProfileSchema = z.string().regex(USAGE_PROFILE_PATTERN);

export type UsageProfile =
  | { kind: "constant" | "growing" | "spikes" }
  | { kind: "silent-after" | "offline-every"; days: number };

export const DEFAULT_USAGE_PROFILE = "constant";

export function parseUsageProfile(text: string): UsageProfile | null {
  const match = USAGE_PROFILE_PATTERN.exec(text);
  if (!match) {
    return null;
  }
  const [, kind = "", withDays, days] = match;
  if (withDays === undefined) {
    return { kind: kind as "constant" | "growing" | "spikes" };
  }
  return { kind: withDays as "silent-after" | "offline-every", days: Number(days) };
}

const BASE_UNITS = 100;
const SPIKE_EVERY = 5;
const SPIKE_FACTOR = 20;
const GROWTH_UNITS = 10;

export function usageAt(profile: UsageProfile, day: number): number | null {
  switch (profile.kind) {
    case "constant":
      return BASE_UNITS;
    case "growing":
      return GROWTH_UNITS * day;
    case "spikes":
      return day % SPIKE_EVERY === 0 ? BASE_UNITS * SPIKE_FACTOR : BASE_UNITS;
    case "silent-after":
      return day <= profile.days ? BASE_UNITS : null;
    case "offline-every":
      return BASE_UNITS;
  }
}

export function isOfflineAt(profile: UsageProfile, day: number): boolean {
  return profile.kind === "offline-every" && day % profile.days === 0;
}

export const SIMULATOR_ADDRESS_PATTERN = /^simulator:sim_[0-9A-Z]{26}$/;

export const simulatorSummarySchema = z.object({
  accepted: z.number().int(),
  rejected: z.number().int(),
  errors: z.record(z.string(), z.number().int()),
  states: z.record(z.string(), z.number().int()),
  rounds: z.number().int(),
  calls: z.number().int(),
  latencyMs: z.object({ p50: z.number(), p95: z.number(), max: z.number() }),
  deactivated: z.number().int(),
  usageKey: z.string().nullable(),
  failure: z.string().nullable(),
});
export type SimulatorSummary = z.infer<typeof simulatorSummarySchema>;
