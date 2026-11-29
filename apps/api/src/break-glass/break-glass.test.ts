import { expect, test } from "bun:test";
import { memberships } from "@marquekey/db/members";
import { notificationEvents, notifications } from "@marquekey/db/notifications";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { users } from "@marquekey/db/users";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";
import { sendDueDeliveries } from "../notification-deliveries/notification-deliveries.email.ts";
import { fanOutPendingEvents } from "../notification-deliveries/notification-deliveries.fanout.ts";
import { outboxOf, vendorWith } from "../notifications/test/notifications.lab.ts";

const random = seededRandom("break-glass");
const harness = useHarness("break_glass");

test("an operator without a membership reads the only vendor while a break-glass grant lasts", async () => {
  const vendorId = fixtureId(random, "ven_");
  await harness.request({ vendorId, mode: "test", resellerId: null }, "GET", "/v1/me");
  const operator = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  await harness.db.delete(memberships).where(eq(memberships.userId, operator.userId));
  const principal: TestPrincipal = { vendorId, mode: "test", resellerId: null, userId: operator.userId };
  expect((await harness.request(principal, "GET", "/v1/api-keys")).status).toBe(403);
  const opened = await harness.request(principal, "POST", "/v1/break-glass", {
    level: "read",
    reason: "support ticket 42 needs a look",
    minutes: 30,
  });
  expect(opened.status).toBe(201);
  expect((await harness.request(principal, "GET", "/v1/api-keys")).status).toBe(200);
  expect((await harness.request(principal, "DELETE", "/v1/api-keys/key_x")).status).toBe(403);
  const grant = opened.json as { id: string };
  expect((await harness.request(principal, "DELETE", `/v1/break-glass/${grant.id}`)).status).toBe(200);
  expect((await harness.request(principal, "GET", "/v1/api-keys")).status).toBe(403);
});

test("a grant cannot last longer than the setting", async () => {
  const vendorId = fixtureId(random, "ven_");
  const operator = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  await harness.db.update(users).set({ isInstanceOperator: true }).where(eq(users.id, operator.userId));
  const response = await harness.request(
    { vendorId, mode: "test", resellerId: null, userId: operator.userId },
    "POST",
    "/v1/break-glass",
    { level: "admin", reason: "a long enough reason", minutes: 1_000 },
  );
  expect(response.status).toBe(400);
});

test("an admin grant keeps the admin role but does not invite people or create API keys", async () => {
  const vendorId = fixtureId(random, "ven_");
  await harness.request({ vendorId, mode: "test", resellerId: null }, "GET", "/v1/me");
  const operator = await harness.createUser({ vendorId, role: "owner", isOperator: true });
  await harness.db.delete(memberships).where(eq(memberships.userId, operator.userId));
  const principal: TestPrincipal = { vendorId, mode: "test", resellerId: null, userId: operator.userId };
  const opened = await harness.request(principal, "POST", "/v1/break-glass", {
    level: "admin",
    reason: "support ticket 43 needs a fix",
    minutes: 30,
  });
  expect(opened.status).toBe(201);
  expect((await harness.request(principal, "GET", "/v1/api-keys")).status).toBe(200);
  const invited = await harness.request(principal, "POST", "/v1/invitations", {
    email: "second-self@example.com",
    role: "admin",
  });
  expect(invited.status).toBe(403);
  expect(invited.json).toMatchObject({ code: "forbidden", message: "break-glass access does not invite people" });
  const key = await harness.request(principal, "POST", "/v1/api-keys", { name: "persist", scopes: ["licenses:read"] });
  expect(key.status).toBe(403);
  expect(key.json).toMatchObject({ code: "forbidden", message: "break-glass access does not create API keys" });
});

test("opening break-glass tells the owners of every vendor in the bell and by email, once per grant", async () => {
  const first = await vendorWith(harness, ["owner", "admin"]);
  const second = await vendorWith(harness, ["owner"]);
  const operator = await harness.createUser({ vendorId: first.vendorId, role: "owner", isOperator: true });
  const principal: TestPrincipal = {
    vendorId: first.vendorId,
    mode: "test",
    resellerId: null,
    userId: operator.userId,
  };
  const opened = await harness.request(principal, "POST", "/v1/break-glass", {
    level: "read",
    reason: "support ticket 44 needs a look",
    minutes: 15,
  });
  expect(opened.status).toBe(201);
  await fanOutPendingEvents(harness.deps);
  harness.clock.advance(120_000);
  await sendDueDeliveries(harness.deps);
  for (const lab of [first, second]) {
    const inbox = await harness.db
      .select({ type: notificationEvents.type })
      .from(notifications)
      .innerJoin(notificationEvents, eq(notificationEvents.id, notifications.notificationEventId))
      .where(eq(notifications.userId, lab.userId("owner")));
    expect(inbox.filter((row) => row.type === "break_glass.opened")).toHaveLength(1);
    const mails = (await outboxOf(harness, lab.vendorId)).filter(({ mail }) => mail.subject.includes("break-glass"));
    const [owner] = await harness.db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, lab.userId("owner")));
    const toOwner = mails.filter(({ mail }) => mail.to === owner?.email);
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0]?.mail.text).toContain("support ticket 44 needs a look");
  }
  const adminInbox = await harness.db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, first.userId("admin")));
  expect(adminInbox).toHaveLength(0);
});
