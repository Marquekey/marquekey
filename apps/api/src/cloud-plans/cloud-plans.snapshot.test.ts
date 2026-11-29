import { expect, test } from "bun:test";
import { activeLicenseSnapshots } from "@marquekey/db/cloud-usage";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { snapshotActiveLicenses } from "./cloud-plans.snapshot.ts";

const harness = useHarness("cloud_plans_snapshot");

test("the snapshot job drops the daily counts older than cloud.snapshots.retentionMonths", async () => {
  await seedProfile(harness.deps, "cloud");
  const ctx = createFixtureContext(harness.sql, { seed: "cloud-plans-snapshot" });
  await makeVendor(ctx);
  const vendorId = ctx.tenant.vendorId;
  const days = ["2023-11-30", "2023-12-02", "2025-06-01"];
  await harness.db
    .insert(activeLicenseSnapshots)
    .values(
      days.map((day) => ({ vendorId, day, productId: null, activeLicenses: 1, computedAt: harness.clock.now() })),
    );
  await snapshotActiveLicenses(harness.apiDeps);
  const kept = await harness.db
    .select({ day: activeLicenseSnapshots.day })
    .from(activeLicenseSnapshots)
    .where(eq(activeLicenseSnapshots.vendorId, vendorId));
  expect(kept.map((row) => row.day).sort()).toEqual(["2023-12-02", "2025-06-01"]);
});
