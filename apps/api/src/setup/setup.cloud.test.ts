import { expect, test } from "bun:test";
import { cloudPlans, vendorPlans } from "@marquekey/db/cloud-plans";
import { vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { issueSetupLink } from "./setup.service.ts";

const harness = useHarness("setup_cloud");

test("on cloud the setup creates the vendor of the operator on the internal plan, in the region, with a free slug", async () => {
  await seedProfile(harness.deps, "cloud");
  await harness.db.insert(vendors).values({ id: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R9", name: "Taken", slug: "operator" });
  const link = await issueSetupLink(harness.deps);
  const done = await harness.request(null, "POST", "/v1/setup", {
    token: new URL(link.url).searchParams.get("token") ?? "",
    email: "operator@cloud.test",
    name: "Operator",
    password: "a long enough password",
    vendorName: "Operator",
  });
  expect(done.status).toBe(201);
  const vendorId = (done.json as { vendor: { id: string; slug: string } }).vendor.id;
  expect((done.json as { vendor: { slug: string } }).vendor.slug).toBe("operator-2");
  const [vendor] = await harness.db.select().from(vendors).where(eq(vendors.id, vendorId));
  expect(vendor?.regionKey).toBe("eu-central");
  const [assignment] = await harness.db
    .select({ key: cloudPlans.key, assignedBy: vendorPlans.assignedBy })
    .from(vendorPlans)
    .innerJoin(cloudPlans, eq(cloudPlans.id, vendorPlans.planId))
    .where(eq(vendorPlans.vendorId, vendorId));
  expect(assignment).toEqual({ key: "internal", assignedBy: "system" });
});
