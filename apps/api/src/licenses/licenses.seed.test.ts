import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { licenseDocuments } from "@marquekey/db/licenses";
import { DEV_PRODUCTS, seedDev } from "@marquekey/db/seed-dev";
import { verifyBundle } from "@marquekey/format/verify";
import { numericDate } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { seedTestTrust } from "../trust/trust.seed.ts";
import { recoveryCodeStorage } from "../two-factors/two-factors.service.ts";
import { seedTestDocuments } from "./licenses.seed.ts";

const harness = useHarness("licenses_seed");

test("the dev seed signs a test license per product that verifies with the test root of its product", async () => {
  const result = await seedDev(harness.sql, {
    now: harness.clock.now(),
    sessionSecret: randomBytes(32).toString("hex"),
    sealRecoveryCodes: recoveryCodeStorage(harness.deps).encrypt,
  });
  if (!result.seeded) {
    throw new Error("the dev seed did not run");
  }
  expect(result.licenses).toHaveLength(DEV_PRODUCTS.length);
  const roots = await seedTestTrust(
    harness.deps,
    result.vendorId,
    result.licenses.map((license) => license.productId),
  );
  const bundles = await seedTestDocuments(harness.deps, result.vendorId, result.licenses);
  const now = numericDate(harness.clock.now());
  for (const signed of bundles) {
    const root = roots.get(signed.productId) ?? "";
    expect(root).toMatch(/^mk_pub_test_/);
    const verified = await verifyBundle(signed.bundle, {
      product: signed.productId,
      roots: [root],
      instance: signed.instanceJkt,
      now,
    });
    expect(verified).toMatchObject({ state: { result: "valid" }, features: ["reports"], limits: { seats: 5 } });
  }
  const [first, second] = bundles;
  await expect(
    verifyBundle(first?.bundle ?? "", {
      product: first?.productId ?? "",
      roots: [roots.get(second?.productId ?? "") ?? ""],
      instance: first?.instanceJkt ?? "",
      now,
    }),
  ).rejects.toThrow();
  const documents = await harness.db
    .select()
    .from(licenseDocuments)
    .where(eq(licenseDocuments.vendorId, result.vendorId));
  expect(documents).toHaveLength(DEV_PRODUCTS.length);
});
