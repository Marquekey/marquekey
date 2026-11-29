import { beforeAll, expect, test } from "bun:test";
import { cloudPlans } from "@marquekey/db/cloud-plans";
import { products } from "@marquekey/db/products";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import { addDays } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { assignVendorPlan, DEV_PLAN_KEY } from "../cloud-plans/cloud-plans.service.ts";
import { isReservedVendorSlug } from "../infra/host.ts";
import { vendorOfWebHost } from "../infra/host-routing.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { productSrc } from "../product-hosts/product-hosts.service.ts";
import { seedProfile } from "../profiles/profiles.service.ts";
import { insertVendorWithFreeSlug } from "./vendors.service.ts";

const harness = useHarness("vendors_slug");
const random = seededRandom("vendors-slug");

beforeAll(async () => {
  await seedProfile(harness.deps, "cloud");
});

async function ownerOf(slug: string, createdAt = harness.clock.now()): Promise<TestPrincipal> {
  const vendorId = fixtureId(random, "ven_");
  await harness.db.insert(vendors).values({ id: vendorId, name: slug, slug, createdAt });
  return { vendorId, mode: "test", resellerId: null, role: "owner" };
}

const codeOf = (response: { json: unknown }) => (response.json as { code?: string } | null)?.code;

test("the slug changes once in the first days and the old one keeps serving the vendor as an alias", async () => {
  const owner = await ownerOf("first-name");
  const before = await harness.request(owner, "GET", "/v1/cloud/vendor/slug");
  expect(before.json).toMatchObject({ slug: "first-name", host: "first-name.marquekey.io", isEditable: true });
  const changed = await harness.request(owner, "PUT", "/v1/cloud/vendor/slug", { slug: "second-name" });
  expect(changed.status).toBe(200);
  const view = changed.json as { slug: string; previousSlug: string; aliasUntil: string; isEditable: boolean };
  expect(view).toMatchObject({ slug: "second-name", previousSlug: "first-name", isEditable: false });
  const now = harness.clock.now();
  expect(await vendorOfWebHost(harness.db, "second-name.marquekey.io", now)).toBe(owner.vendorId);
  expect(await vendorOfWebHost(harness.db, "first-name.marquekey.io", now)).toBe(owner.vendorId);
  expect(await vendorOfWebHost(harness.db, "first-name.marquekey.io", addDays(new Date(view.aliasUntil), 1))).toBe(
    null,
  );
  const again = await harness.request(owner, "PUT", "/v1/cloud/vendor/slug", { slug: "third-name" });
  expect([again.status, codeOf(again)]).toEqual([409, "vendor_slug_locked"]);
});

test("nobody takes the old slug of another vendor nor a reserved one", async () => {
  const owner = await ownerOf("kept-name");
  await harness.request(owner, "PUT", "/v1/cloud/vendor/slug", { slug: "new-kept-name" });
  const other = await ownerOf("other-name");
  const taken = await harness.request(other, "PUT", "/v1/cloud/vendor/slug", { slug: "kept-name" });
  expect([taken.status, codeOf(taken)]).toEqual([409, "vendor_slug_taken"]);
  const current = await harness.request(other, "PUT", "/v1/cloud/vendor/slug", { slug: "new-kept-name" });
  expect([current.status, codeOf(current)]).toEqual([409, "vendor_slug_taken"]);
  const reserved = await harness.request(other, "PUT", "/v1/cloud/vendor/slug", { slug: "www" });
  expect([reserved.status, codeOf(reserved)]).toEqual([409, "vendor_slug_taken"]);
  const created = await harness.db.transaction((tx) =>
    insertVendorWithFreeSlug(harness.deps, tx, { name: "Kept Name", at: harness.clock.now() }),
  );
  expect(created.slug).toBe("kept-name-2");
  expect(created.regionKey).toBe("eu-central");
});

test("after cloud.slug.editableDays the slug no longer changes", async () => {
  const owner = await ownerOf("late-name", addDays(harness.clock.now(), -8));
  const view = await harness.request(owner, "GET", "/v1/cloud/vendor/slug");
  expect(view.json).toMatchObject({ isEditable: false, editableUntil: null });
  const late = await harness.request(owner, "PUT", "/v1/cloud/vendor/slug", { slug: "later-name" });
  expect([late.status, codeOf(late)]).toEqual([409, "vendor_slug_locked"]);
  const [row] = await harness.db.select().from(vendors).where(eq(vendors.id, owner.vendorId));
  expect(row?.slug).toBe("late-name");
});

test("in cloud a new product serves its documents from the host of the vendor, and changing the slug moves that src", async () => {
  const owner = await ownerOf("src-name");
  const [dev] = await harness.db.select().from(cloudPlans).where(eq(cloudPlans.key, DEV_PLAN_KEY));
  await harness.db.transaction((tx) =>
    assignVendorPlan(tx, {
      vendorId: owner.vendorId,
      planId: dev?.id ?? "",
      assignedBy: "operator",
      at: harness.clock.now(),
    }),
  );
  const created = await harness.request(owner, "POST", "/v1/products", { slug: "src-product", name: "Src product" });
  expect(created.status).toBe(201);
  const productId = (created.json as { id: string }).id;
  const productOf = async () => {
    const [row] = await harness.db.select().from(products).where(eq(products.id, productId));
    if (!row) {
      throw new Error("the product is missing");
    }
    return row;
  };
  expect((await productOf()).srcUrl).toBe("https://src-name.marquekey.io");
  expect(await productSrc(harness.deps, await productOf(), "live")).toBe("https://src-name.marquekey.io");
  const changed = await harness.request(owner, "PUT", "/v1/cloud/vendor/slug", { slug: "src-renamed" });
  expect(changed.status).toBe(200);
  expect(await productSrc(harness.deps, await productOf(), "live")).toBe("https://src-renamed.marquekey.io");
  const back = await harness.request(owner, "PATCH", `/v1/products/${productId}`, { srcUrl: null, keepAlias: true });
  expect((back.json as { srcUrl: string | null }).srcUrl).toBeNull();
  const again = await harness.request(owner, "PATCH", `/v1/products/${productId}`, {
    srcUrl: "https://src-renamed.marquekey.io",
  });
  expect([again.status, (again.json as { srcUrl: string | null }).srcUrl]).toEqual([
    200,
    "https://src-renamed.marquekey.io",
  ]);
});

test("the slugs of the fixed SSO pages are reserved", () => {
  for (const slug of ["confirm", "link", "error"]) {
    expect(isReservedVendorSlug(harness.deps, slug)).toBe(true);
  }
  expect(isReservedVendorSlug(harness.deps, "acme")).toBe(false);
});
