import { expect, test } from "bun:test";
import { ssoConnections } from "@marquekey/db/enterprise/sso";
import { sessions } from "@marquekey/db/sessions";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("platform-tokens");
const harness = useHarness("platform_tokens");
const operator: TestPrincipal = {
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  isOperator: true,
};

test("an operator token reads the operator routes and never writes", async () => {
  const created = await harness.request(operator, "POST", "/v1/platform-tokens", {
    name: "monitoring",
    expiresInDays: 30,
  });
  expect(created.status).toBe(201);
  const { secret, token } = created.json as { secret: string; token: { id: string; prefix: string } };
  expect(secret.startsWith("mk_pt_")).toBe(true);
  expect(token.prefix).toBe(secret.slice(0, 10));
  const read = await harness.app.request("/v1/platform-tokens", { headers: { authorization: `Bearer ${secret}` } });
  expect(read.status).toBe(200);
  expect(await read.text()).not.toContain(secret);
  const write = await harness.app.request("/v1/platform-tokens", {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "again", expiresInDays: 1 }),
  });
  expect(write.status).toBe(401);
  const vendorRoute = await harness.app.request("/v1/users", { headers: { authorization: `Bearer ${secret}` } });
  expect(vendorRoute.status).toBe(401);
  expect((await harness.request(operator, "DELETE", `/v1/platform-tokens/${token.id}`)).status).toBe(200);
  const revoked = await harness.app.request("/v1/platform-tokens", { headers: { authorization: `Bearer ${secret}` } });
  expect(revoked.status).toBe(401);
});

test("an owner who is not the operator cannot create tokens and the length is capped", async () => {
  const owner = harness.principal();
  expect((await harness.request(owner, "POST", "/v1/platform-tokens", { name: "x", expiresInDays: 1 })).status).toBe(
    403,
  );
  const tooLong = await harness.request(operator, "POST", "/v1/platform-tokens", { name: "x", expiresInDays: 200 });
  expect(tooLong.status).toBe(400);
});

test("a recent SSO sign-in of the operator does not count as reauthentication; its own password does", async () => {
  const vendorId = fixtureId(random, "ven_");
  const user = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  const ssoConnectionId = fixtureId(random, "sso_");
  await harness.db
    .insert(ssoConnections)
    .values({ id: ssoConnectionId, vendorId, protocol: "oidc", name: "Vendor IdP", status: "active", config: {} });
  const { browser } = await harness.signIn(user);
  await harness.db
    .update(sessions)
    .set({ authMethod: "sso", ssoConnectionId, vendorId, secondFactorAt: harness.clock.now() })
    .where(eq(sessions.userId, user.userId));
  const refused = await browser.request("POST", "/v1/platform-tokens", { name: "sso", expiresInDays: 1 });
  expect([refused.status, (refused.json as { code?: string }).code]).toEqual([403, "reauth_required"]);
  await harness.db
    .update(sessions)
    .set({ reauthenticatedAt: harness.clock.now(), reauthMethod: "sso" })
    .where(eq(sessions.userId, user.userId));
  const bySsoReauth = await browser.request("POST", "/v1/platform-tokens", { name: "sso", expiresInDays: 1 });
  expect((bySsoReauth.json as { code?: string }).code).toBe("reauth_required");
  const reauth = await browser.request("POST", "/v1/sessions/reauthenticate", { password: user.password });
  expect(reauth.status).toBe(200);
  const created = await browser.request("POST", "/v1/platform-tokens", { name: "sso", expiresInDays: 1 });
  expect(created.status).toBe(201);
});
