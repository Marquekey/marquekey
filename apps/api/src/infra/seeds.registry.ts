import type { SeedDevResult } from "@marquekey/db/seed-dev";
import type { Deps } from "./context.ts";
import { memoizedDiscovery } from "./discovery.ts";

export const DEV_SEED_MODE = "test";

export type SeededDev = Extract<SeedDevResult, { seeded: true }>;

export interface DevSeed {
  id: string;
  order: number;
  run: (deps: Deps, seeded: SeededDev) => Promise<string[]>;
}

function isSeeds(value: unknown): value is readonly DevSeed[] {
  return Array.isArray(value) && value.every((item) => typeof item === "object" && item !== null && "run" in item);
}

const discovered = memoizedDiscovery(".seed.ts", "seeds", isSeeds, (seed) => seed.id);

export async function devSeeds(): Promise<readonly DevSeed[]> {
  return [...(await discovered())].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
