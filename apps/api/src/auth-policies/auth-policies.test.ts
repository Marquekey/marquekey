import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { addHours } from "@marquekey/platform/time";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("auth-policies");
const harness = useHarness("auth_policies");

test("a vendor shortens the life of its sessions within the limits of the instance", async () => {
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  const tooLong = await harness.request(owner, "PUT", "/v1/auth-policy", {
    sessionMaxAgeHours: 2,
    sessionIdleMinutes: 9_999,
  });
  expect(tooLong.status).toBe(400);
  const saved = await harness.request(owner, "PUT", "/v1/auth-policy", {
    sessionMaxAgeHours: 2,
    sessionIdleMinutes: 720,
  });
  expect(saved.status).toBe(200);
  expect(saved.json).toMatchObject({ sessionMaxAgeHours: 2, sessionIdleMinutes: 720 });
  const old = { ...owner, authenticatedAt: addHours(harness.clock.now(), -3) };
  const rejected = await harness.request(old, "GET", "/v1/auth-policy");
  expect(rejected.status).toBe(401);
});

test("only the owner changes the auth policy, the session limits and the SSO requirement alike", async () => {
  const vendorId = fixtureId(random, "ven_");
  const owner: TestPrincipal = { vendorId, mode: "live", resellerId: null };
  const admin: TestPrincipal = { ...owner, role: "admin" };
  const policy = { sessionMaxAgeHours: 4, sessionIdleMinutes: 60 };
  const limits = await harness.request(admin, "PUT", "/v1/auth-policy", {
    sessionMaxAgeHours: null,
    sessionIdleMinutes: null,
  });
  expect(limits.status).toBe(403);
  expect(limits.json).toMatchObject({ code: "forbidden", permission: "vendor:manage" });
  const turnOn = await harness.request(admin, "PUT", "/v1/auth-policy", { ...policy, ssoRequired: true });
  expect(turnOn.status).toBe(403);
  const unchanged = await harness.request(admin, "PUT", "/v1/auth-policy", { ...policy, ssoRequired: false });
  expect(unchanged.status).toBe(403);
  const read = await harness.request(admin, "GET", "/v1/auth-policy");
  expect(read.status).toBe(200);
  expect(read.json).toMatchObject({ sessionMaxAgeHours: null, sessionIdleMinutes: null, ssoRequired: false });
  const byOwner = await harness.request(owner, "PUT", "/v1/auth-policy", policy);
  expect(byOwner.status).toBe(200);
  expect(byOwner.json).toMatchObject({ ...policy, ssoRequired: false });
});
