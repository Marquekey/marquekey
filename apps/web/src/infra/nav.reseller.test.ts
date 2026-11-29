import assert from "node:assert/strict";
import { test } from "node:test";
import { Gem } from "lucide-react";
import { isVendorOnlyPath, type NavItem, RESELLER_NAV_PATHS, resellerNavFor } from "./nav.ts";

const item = (path: string): NavItem => ({
  path,
  permission: undefined,
  section: "sales",
  label: { id: path, message: path },
  icon: Gem,
});

const ITEMS = [
  "/",
  "/licenses",
  "/customers",
  "/products",
  "/trust",
  "/sales/resellers",
  "/sales/pricing",
  "/organization/users",
].map(item);

test("a reseller only gets the pages its API answers", () => {
  assert.deepEqual(
    resellerNavFor(ITEMS).map((entry) => entry.path),
    ["/licenses", "/customers", "/sales/resellers", "/sales/pricing"],
  );
  assert.ok(RESELLER_NAV_PATHS.includes("/licenses"));
});

test("a vendor page, its detail pages and the home are closed to a reseller", () => {
  assert.equal(isVendorOnlyPath(ITEMS, "/"), true);
  assert.equal(isVendorOnlyPath(ITEMS, "/products/prd_1"), true);
  assert.equal(isVendorOnlyPath(ITEMS, "/organization/users"), true);
  assert.equal(isVendorOnlyPath(ITEMS, "/licenses/lic_1"), false);
  assert.equal(isVendorOnlyPath(ITEMS, "/profile"), false);
  assert.equal(isVendorOnlyPath(ITEMS, "/sales/pricing"), false);
});

test("onboarding is a page of the vendor, not of a reseller", () => {
  assert.equal(isVendorOnlyPath(ITEMS, "/onboarding"), true);
});
