import type { ProductRoot } from "./rotation.queries.ts";

export const ROTATION_STEPS = ["add", "publish", "promote", "retire"] as const;
export type RotationStep = (typeof ROTATION_STEPS)[number];

export interface Rotation {
  step: RotationStep;
  incoming: ProductRoot | null;
  outgoing: ProductRoot | null;
}

export function rotationOf(roots: readonly ProductRoot[]): Rotation {
  const active = roots.filter((root) => root.status === "active");
  const current = active.find((root) => root.isCurrent);
  const others = active.filter((root) => !root.isCurrent);
  if (!current || others.length === 0) {
    return { step: "add", incoming: null, outgoing: null };
  }
  const isNewer = (root: ProductRoot) => root.createdAt > current.createdAt;
  const incoming = others.find(isNewer) ?? null;
  if (incoming) {
    return { step: incoming.minVersion === null ? "publish" : "promote", incoming, outgoing: null };
  }
  return { step: "retire", incoming: current, outgoing: others[0] ?? null };
}

export function publicKeySnippet(keys: readonly string[]): string {
  return `publicKey: [${keys.map((key) => JSON.stringify(key)).join(", ")}]`;
}
