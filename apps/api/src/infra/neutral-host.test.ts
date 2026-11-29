import { beforeAll, expect, test } from "bun:test";
import { makeBrand, makeBrandDomain } from "@marquekey/db/testing/brands.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { createApp } from "../app.ts";
import { STORE_MODE_HEADER } from "./host-routing.ts";
import { useHarness } from "./testing.ts";

const harness = useHarness("neutral_host");
const random = seededRandom("neutral-host");
const ownerId = fixtureId(random, "ven_");
const otherId = fixtureId(random, "ven_");
const SERVED = "shop.owner-neutral.test";
const UNVERIFIED = "unverified.owner-neutral.test";
const PENDING_OF_OTHER = "pending.other-neutral.test";
const UNKNOWN = "ghost.nowhere-neutral.test";
const SITE_PATHS = [
  "/v1/store/products",
  "/v1/store/orbit/catalog",
  "/v1/store/me",
  "/v1/portal/licenses",
  "/v1/public/brand",
  "/",
  "/sign-in",
  "/portal",
  "/test/portal",
];

async function seedHosts() {
  for (const [vendorId, slug] of [
    [ownerId, "owner-neutral"],
    [otherId, "other-neutral"],
  ] as const) {
    const ctx = createFixtureContext(harness.sql, {
      seed: `neutral-host:${vendorId}`,
      tenant: { vendorId, mode: "live", resellerId: null },
    });
    await makeVendor(ctx, { slug });
    const brand = await makeBrand(ctx, {});
    if (vendorId === ownerId) {
      await makeBrandDomain(ctx, { brand, host: SERVED, status: "verified", verifiedAt: new Date(0) });
      await makeBrandDomain(ctx, { brand, host: UNVERIFIED, purpose: "portal", status: "pending" });
    } else {
      await makeBrandDomain(ctx, { brand, host: PENDING_OF_OTHER, status: "pending" });
    }
  }
}

beforeAll(seedHosts);

async function answer(app: ReturnType<typeof createApp>, host: string, path: string, init: RequestInit = {}) {
  const response = await app.request(`http://${host}${path}`, {
    ...init,
    headers: { [STORE_MODE_HEADER]: "test", ...init.headers },
  });
  return { response, status: response.status, type: response.headers.get("content-type"), text: await response.text() };
}

test("a store or portal surface on a host that serves no site answers the same neutral 404, with the security headers and no platform name", async () => {
  const app = createApp({ ...harness.apiDeps, log: () => {} });
  for (const path of SITE_PATHS) {
    const replies = await Promise.all([UNKNOWN, UNVERIFIED, PENDING_OF_OTHER].map((host) => answer(app, host, path)));
    for (const reply of replies) {
      expect([path, reply.status, reply.type, reply.text]).toEqual([
        path,
        404,
        "text/plain; charset=utf-8",
        "Not found",
      ]);
      expect(reply.response.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(reply.response.headers.get("content-security-policy"), path).toContain("frame-ancestors 'none'");
      const headers: string[] = [];
      reply.response.headers.forEach((value, name) => {
        headers.push(`${name}: ${value}`);
      });
      expect(headers.join("\n"), path).not.toMatch(/marquekey/i);
    }
  }
});

test("the vendor API, the instance protocol, SCIM, a served host, the public host and errors other than not found keep their problem body", async () => {
  const app = createApp({ ...harness.apiDeps, log: () => {} });
  const publicHost = new URL(harness.config.MARQUEKEY_PUBLIC_URL).host;
  const cases = [
    { host: UNKNOWN, path: "/v1/missing", status: 404, code: "not_found" },
    { host: UNKNOWN, path: "/v1/products", status: 401 },
    { host: UNVERIFIED, path: "/v1/instance/artifacts", status: 401 },
    { host: UNVERIFIED, path: "/v1/instance/missing", status: 404, code: "not_found" },
    { host: SERVED, path: "/v1/store/nothing/here", status: 404, code: "not_found" },
    { host: publicHost, path: "/v1/store/products", status: 404, code: "not_found" },
  ];
  for (const { host, path, status, code } of cases) {
    const reply = await answer(app, host, path);
    expect([host, path, reply.status, reply.type]).toEqual([host, path, status, "application/problem+json"]);
    if (code) {
      expect(JSON.parse(reply.text).code, `${host}${path}`).toBe(code);
    }
  }
  const badMode = await answer(app, UNKNOWN, "/v1/store/products", { headers: { [STORE_MODE_HEADER]: "staging" } });
  expect([badMode.status, badMode.type]).toEqual([400, "application/problem+json"]);
  expect(JSON.parse(badMode.text).code).toBe("invalid_request");
});
