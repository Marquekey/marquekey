import type { Deps } from "../infra/context.ts";
import { DEV_SEED_MODE, type DevSeed } from "../infra/seeds.registry.ts";
import { createModeTrust, currentRoot, modeOf } from "./trust.service.ts";

export async function seedTestTrust(
  deps: Deps,
  vendorId: string,
  productIds: readonly string[],
): Promise<Map<string, string>> {
  const publicKeys = new Map<string, string>();
  for (const productId of new Set(productIds)) {
    const scope = { vendorId, productId, mode: DEV_SEED_MODE } as const;
    await deps.db.transaction((tx) => createModeTrust(deps, tx, { type: "system" }, scope));
    const root = await currentRoot(deps.db, scope, await modeOf(deps.db, scope, "none"));
    if (!root) {
      throw new Error(`the test root of ${productId} was not created`);
    }
    publicKeys.set(productId, root.publicKey);
  }
  return publicKeys;
}

export const seeds: readonly DevSeed[] = [
  {
    id: "trust",
    order: 10,
    run: async (deps, seeded) => {
      const roots = await seedTestTrust(
        deps,
        seeded.vendorId,
        seeded.licenses.map((license) => license.productId),
      );
      return [...roots].map(([productId, publicKey]) => `test root of ${productId}: ${publicKey}`);
    },
  },
];
