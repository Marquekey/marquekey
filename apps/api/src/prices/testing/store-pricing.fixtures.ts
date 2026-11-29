import { expect } from "bun:test";
import { storeSettings } from "@marquekey/db/store-settings";
import { and, eq } from "drizzle-orm";
import type { Harness, TestPrincipal } from "../../infra/testing.ts";

let counter = 0;

export const ownerOf = (vendorId: string, extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId,
  mode: "test",
  resellerId: null,
  ...extra,
});

export async function storeProduct(
  harness: Harness,
  vendorId: string,
  settings: Partial<typeof storeSettings.$inferInsert> = {},
) {
  const owner = ownerOf(vendorId);
  const created = await harness.request(owner, "POST", "/v1/products", {
    slug: `store-${counter++}`,
    name: "Store product",
  });
  const productId = (created.json as { id: string }).id;
  const base = `/v1/products/${productId}`;
  for (const body of [{ code: "reports" }, { code: "audit" }, { code: "beta", sellable: false }]) {
    expect((await harness.request(owner, "POST", `${base}/features`, body)).status).toBe(201);
  }
  expect((await harness.request(owner, "POST", `${base}/limits`, { code: "seats" })).status).toBe(201);
  const plan = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: `pro-${counter++}`,
    name: "Pro",
    features: ["reports"],
  });
  expect(plan.status).toBe(201);
  const listed = await harness.request(owner, "GET", `/v1/plans?productId=${productId}`);
  const custom = (listed.json as { data: { id: string; slug: string }[] }).data.find((item) => item.slug === "custom");
  await harness.db
    .update(storeSettings)
    .set({ updatedAt: harness.clock.now(), ...settings })
    .where(
      and(eq(storeSettings.vendorId, vendorId), eq(storeSettings.productId, productId), eq(storeSettings.mode, "test")),
    );
  return {
    owner,
    productId,
    planId: (plan.json as { id: string }).id,
    customPlanId: custom?.id ?? "",
  };
}

export async function newPlan(harness: Harness, owner: TestPrincipal, productId: string, extra = {}) {
  const created = await harness.request(owner, "POST", "/v1/plans", {
    productId,
    slug: `plan-${counter++}`,
    name: "Plan",
    ...extra,
  });
  expect(created.status).toBe(201);
  return (created.json as { id: string }).id;
}
