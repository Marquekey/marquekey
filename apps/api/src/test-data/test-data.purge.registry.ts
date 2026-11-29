import type { TestDataPurge } from "@marquekey/db/purge";
import type { Deps } from "../infra/context.ts";
import { memoizedDiscovery } from "../infra/discovery.ts";

function isPurges(value: unknown): value is readonly TestDataPurge<Deps>[] {
  return Array.isArray(value) && value.every((item) => typeof item === "object" && item !== null && "run" in item);
}

const discovered = memoizedDiscovery(".purge.ts", "purges", isPurges, (purge) => purge.name);

export async function discoverPurges(): Promise<readonly TestDataPurge<Deps>[]> {
  return [...(await discovered())].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}
