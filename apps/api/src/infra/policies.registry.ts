import { POLICIES, type Policy } from "./authz.ts";
import { memoizedDiscovery } from "./discovery.ts";

function isPolicyList(value: unknown): value is readonly Policy[] {
  return (
    Array.isArray(value) &&
    value.every(
      (policy: Partial<Policy> | null) => typeof policy?.name === "string" && typeof policy.middleware === "function",
    )
  );
}

const featurePolicies = memoizedDiscovery(".policies.ts", "policies", isPolicyList, (policy) => policy.name);

export const ALL_POLICIES: readonly Policy[] = [...POLICIES, ...(await featurePolicies())];

const names = new Set(ALL_POLICIES.map((policy) => policy.name));
if (names.size !== ALL_POLICIES.length) {
  throw new Error("a feature policy repeats the name of another policy");
}
