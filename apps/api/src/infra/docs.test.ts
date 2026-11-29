import { expect, test } from "bun:test";
import { memberships } from "@marquekey/db/members";
import { instanceSettings } from "@marquekey/db/settings";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "./testing.ts";

const harness = useHarness("docs_gate");
const member: TestPrincipal = { vendorId: "ven_01JA0000000000000000000000", mode: "test", resellerId: null };

async function setPublic(value: boolean) {
  await harness.db
    .insert(instanceSettings)
    .values({ key: "docs.public", value })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

test("the docs and the OpenAPI document ask for a dashboard session while docs.public is off", async () => {
  await setPublic(false);
  for (const path of ["/docs", "/docs/guides", "/v1/docs", "/v1/openapi.json"]) {
    const response = await harness.request(null, "GET", path);
    expect(response.status, path).toBe(401);
    expect(response.json, path).toMatchObject({ code: "unauthenticated" });
  }
});

test("a dashboard member reads the OpenAPI document while docs.public is off", async () => {
  await setPublic(false);
  const response = await harness.request(member, "GET", "/v1/openapi.json");
  expect(response.status).toBe(200);
  expect((response.json as { openapi: string }).openapi).toBe("3.1.0");
  expect([200, 404]).toContain((await harness.request(member, "GET", "/docs/")).status);
});

test("a signed-in user without a membership gets 403 unless it operates the instance", async () => {
  await setPublic(false);
  const vendorId = harness.principal().vendorId;
  const user = await harness.createUser({ vendorId, role: "owner" });
  await harness.db.delete(memberships).where(eq(memberships.userId, user.userId));
  const stranger: TestPrincipal = { vendorId, mode: "test", resellerId: null, userId: user.userId };
  for (const path of ["/v1/openapi.json", "/docs/", "/v1/docs"]) {
    const response = await harness.request(stranger, "GET", path);
    expect(response.status, path).toBe(403);
  }
  const operator = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  await harness.db.delete(memberships).where(eq(memberships.userId, operator.userId));
  const asOperator: TestPrincipal = { vendorId, mode: "test", resellerId: null, userId: operator.userId };
  expect((await harness.request(asOperator, "GET", "/v1/openapi.json")).status).toBe(200);
});

test("API keys and CLI tokens are not dashboard sessions and are refused as panel_session_required", async () => {
  await setPublic(false);
  for (const credential of ["api_key", "cli"] as const) {
    const response = await harness.request({ ...member, credential }, "GET", "/v1/openapi.json");
    expect(response.json, credential).toMatchObject({ code: "panel_session_required" });
    expect(response.status, credential).toBeGreaterThanOrEqual(401);
    expect(response.status, credential).toBeLessThanOrEqual(403);
  }
});

test("with docs.public on the OpenAPI document and the docs need no session", async () => {
  await setPublic(true);
  expect((await harness.request(null, "GET", "/v1/openapi.json")).status).toBe(200);
  expect([200, 404]).toContain((await harness.request(null, "GET", "/docs/")).status);
  expect(await harness.request(null, "GET", "/v1/docs")).toMatchObject({ status: 404 });
});
