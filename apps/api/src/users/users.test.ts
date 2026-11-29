import { expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { emailOutbox } from "@marquekey/db/emails";
import { events } from "@marquekey/db/events";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { accounts } from "@marquekey/db/users";
import { and, eq } from "drizzle-orm";
import { TestBrowser, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { queuePasswordReset } from "./users.service.ts";

const random = seededRandom("users");
const harness = useHarness("users");
const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };

test("me shows the user, the session and the vendors with the role of each membership", async () => {
  const me = await harness.request(owner, "GET", "/v1/me");
  expect(me.status).toBe(200);
  expect(me.json).toMatchObject({
    session: { kind: "web", authMethod: "password" },
    vendors: [{ id: owner.vendorId, role: "owner" }],
  });
});

test("me lists the product grants of the user in each vendor, so the dashboard reads the same access as the API", async () => {
  const vendorId = fixtureId(random, "ven_");
  const productId = fixtureId(random, "prod_");
  const ctx = createFixtureContext(harness.sql, {
    seed: "users:grants",
    tenant: { vendorId, productId, mode: "test", resellerId: null },
  });
  await makeVendor(ctx);
  await makeProduct(ctx);
  const vendorOwner: TestPrincipal = { vendorId, mode: "test", resellerId: null };
  const viewer = await harness.createUser({ vendorId, role: "viewer" });
  const member: TestPrincipal = { vendorId, mode: "test", resellerId: null, role: "viewer", userId: viewer.userId };
  const before = await harness.request(member, "GET", "/v1/me");
  expect(before.json).toMatchObject({ vendors: [{ id: vendorId, role: "viewer", grants: [] }] });
  const granted = await harness.request(vendorOwner, "POST", "/v1/product-grants", {
    subjectKind: "user",
    subjectId: viewer.userId,
    productId,
    role: "sales",
  });
  expect(granted.status).toBe(201);
  const after = await harness.request(member, "GET", "/v1/me");
  expect(after.json).toMatchObject({
    vendors: [
      { id: vendorId, grants: [{ productId, levels: { "licenses:manage": "full", "customers:manage": "full" } }] },
    ],
  });
  const ownerMe = await harness.request(vendorOwner, "GET", "/v1/me");
  expect(ownerMe.json).toMatchObject({ vendors: [{ id: vendorId, role: "owner", grants: [] }] });
});

test("the permissions catalog carries the rule of each operation the API applies", async () => {
  const catalog = await harness.request(owner, "GET", "/v1/permissions");
  expect(catalog.status).toBe(200);
  const operations = (catalog.json as { operations: Record<string, unknown>[] }).operations;
  const rule = (operationId: string) => operations.find((operation) => operation.operationId === operationId);
  expect(rule("resellers.create")).toEqual({
    operationId: "resellers.create",
    access: "write",
    writes: "mode",
    permission: "resellers:assign",
    resellerPermission: null,
    reseller: "no",
  });
  expect(rule("plans.copyToLive")).toMatchObject({ access: "write", writes: "live", reseller: "no" });
  expect(rule("plans.update")).toMatchObject({ writes: "mode", reseller: "licensed" });
  expect(rule("stripeConnections.list")).toMatchObject({
    access: "read",
    permission: "stripe:manage",
    resellerPermission: "resellers:manage",
    reseller: "yes",
  });
  expect(rule("licenses.list")).toMatchObject({ access: "read", permission: "licenses:manage" });
});

test("me changes its name and language, and rejects a language the release does not have", async () => {
  const updated = await harness.request(owner, "PATCH", "/v1/me", { name: "New Name", locale: "es" });
  expect(updated.json).toMatchObject({ user: { name: "New Name", locale: "es" } });
  const unknown = await harness.request(owner, "PATCH", "/v1/me", { locale: "xx" });
  expect(unknown.status).toBe(400);
});

test("updating the profile records user.profile_updated in the same write", async () => {
  await harness.request(owner, "PATCH", "/v1/me", { name: "Renamed" });
  const recorded = await harness.db.select().from(events).where(eq(events.action, "user.profile_updated"));
  expect(recorded.length).toBeGreaterThan(0);
});

test("a password reset emails the link with its duration and records the change", async () => {
  const user = await harness.createUser({ vendorId: owner.vendorId, role: "viewer" });
  const browser = new TestBrowser(harness.app, "192.0.2.90");
  expect((await browser.request("POST", "/v1/auth/request-password-reset", { email: user.email })).status).toBe(200);
  let rows = await harness.db.select().from(emailOutbox);
  for (let attempt = 0; attempt < 50 && rows.length === 0; attempt++) {
    await sleep(20);
    rows = await harness.db.select().from(emailOutbox);
  }
  const payloads = await Promise.all(
    rows.map(async (row) =>
      JSON.parse(
        await harness.deps.secrets.open(
          harness.db,
          row.vendorId ? { vendorId: row.vendorId } : "instance",
          row.payloadEnc,
          `email_outbox:${row.id}`,
        ),
      ),
    ),
  );
  const mail = payloads.find((payload: { to: string }) => payload.to === user.email) as { text: string };
  expect(mail.text).toContain("60 minutes");
  const token = /token=([^&\s]+)/.exec(mail.text)?.[1] ?? "";
  const reset = await browser.request("POST", "/v1/auth/reset-password", {
    token,
    newPassword: "a brand new password",
  });
  expect(reset.status).toBe(200);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, "user.password_changed"), eq(events.actorId, user.userId)));
  expect(recorded.map((event) => event.data)).toContainEqual({ via: "reset", sessionsRevoked: true });
});

test("unlinking a social account records user.social_account_unlinked", async () => {
  harness.clock.set(new Date());
  const user = await harness.createUser({ vendorId: owner.vendorId, role: "viewer", withTotp: true });
  await harness.db.insert(accounts).values({
    id: `lgn_${user.userId.slice(4)}`,
    accountId: "gh-1",
    providerId: "github",
    userId: user.userId,
  });
  const headers = await harness.credentialHeaders({ ...owner, userId: user.userId });
  const response = await harness.app.request("/v1/auth/unlink-account", {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ accountId: `lgn_${user.userId.slice(4)}` }),
  });
  expect(response.status).toBe(200);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.action, "user.social_account_unlinked"), eq(events.actorId, user.userId)));
  expect(recorded).toHaveLength(1);
});

test("queuing a password reset email does not wait for the outbox write and logs a failure instead of throwing", async () => {
  const logged: string[] = [];
  const failing = {
    select: () => {
      throw new Error("outbox is down");
    },
  };
  const deps = { ...harness.deps, db: failing as never, log: (event: string) => logged.push(event) };
  expect(
    queuePasswordReset(deps, { userId: "usr_x", email: "x@example.test", token: "t", minutes: 60 }),
  ).toBeUndefined();
  await sleep(10);
  expect(logged).toEqual(["auth.password_reset_email_failed"]);
});
