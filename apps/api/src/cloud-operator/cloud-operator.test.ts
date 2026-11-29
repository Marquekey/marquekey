import { beforeAll, expect, test } from "bun:test";
import { vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { vendorPlans } from "@marquekey/db/cloud-plans";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { notificationEvents } from "@marquekey/db/notifications";
import { twoFactors } from "@marquekey/db/two-factors";
import { users } from "@marquekey/db/users";
import { vendorKek } from "@marquekey/db/vendors";
import { and, eq } from "drizzle-orm";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const harness = useHarness("cloud_operator");
let lab: BillingLab;
const OPERATOR: TestPrincipal = {
  vendorId: "ven_01JB7P9K2AQ3XWZ4Y5V6T7S8R1",
  mode: "test",
  resellerId: null,
  role: "owner",
  isOperator: true,
};

beforeAll(async () => {
  lab = await openBillingLab(harness);
  await lab.insertKey();
  await lab.setPrice("starter", "month", 2900);
});

type Json = Record<string, unknown>;
const codeOf = (response: { json: unknown }) => (response.json as { code?: string } | null)?.code;

async function auditOf(vendorId: string, action: string) {
  return harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, action)));
}

test("the list shows plan, state and the link of the subscription in Stripe, and only the operator reads it", async () => {
  const owner = await lab.vendorOn();
  const paying = await lab.vendorOn();
  await lab.subscribe(paying, "starter");
  const list = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/vendors?limit=200");
  expect(list.status).toBe(200);
  const rows = (list.json as { data: Json[] }).data;
  const free = rows.find((row) => row.id === owner.vendorId);
  const billed = rows.find((row) => row.id === paying.vendorId);
  expect(free).toMatchObject({ status: "active", plan: { planKey: "dev" }, subscription: null, activeLicenses: 0 });
  expect(billed).toMatchObject({ plan: { planKey: "starter" }, subscription: { status: "active" } });
  const subscription = (billed as Json).subscription as Json;
  expect(String(subscription.customerUrl)).toContain("https://dashboard.stripe.com/test/customers/cus_");
  expect(String(subscription.subscriptionUrl)).toContain("/test/subscriptions/sub_");
  expect((await lab.client.request(owner, "GET", "/v1/cloud/operator/vendors")).status).toBe(403);
  const found = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/vendors?q=billing");
  expect((found.json as { data: Json[] }).data.length).toBeGreaterThan(0);
});

test("the detail of a vendor has usage, owners, keys, plan changes and its billing alerts", async () => {
  const owner = await lab.vendorOn();
  await lab.client.request(owner, "GET", "/v1/cloud/billing");
  const detail = await lab.client.request(OPERATOR, "GET", `/v1/cloud/operator/vendors/${owner.vendorId}`);
  expect(detail.status).toBe(200);
  const body = detail.json as Json;
  expect(body.usage).toMatchObject({ activeLicenses: 0 });
  expect((body.owners as Json[]).length).toBe(1);
  expect(body.assignedBy).toBe("signup");
  const missing = await lab.client.request(
    OPERATOR,
    "GET",
    "/v1/cloud/operator/vendors/ven_01JB7P9K2AQ3XWZ4Y5V6T7S8ZZ",
  );
  expect(missing.status).toBe(404);
  const alerts = await lab.client.request(OPERATOR, "GET", `/v1/cloud/operator/vendors/${owner.vendorId}/events`);
  expect(alerts.status).toBe(200);
});

test("assigning a plan changes it, tells the owners and writes operator.action in both audits", async () => {
  const owner = await lab.vendorOn();
  const response = await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
    planKey: "enterprise",
  });
  expect(response.status).toBe(200);
  expect((response.json as Json).plan).toMatchObject({ planKey: "enterprise" });
  expect((await lab.planOf(owner.vendorId))?.assignedBy).toBe("operator");
  const [vendorAudit] = await auditOf(owner.vendorId, "operator.action");
  expect(vendorAudit?.data).toMatchObject({ action: "vendor.assign_plan", planKey: "enterprise" });
  const instanceAudit = await auditOf(OPERATOR.vendorId, "operator.action");
  expect(instanceAudit.some((row) => (row.data as Json).vendorId === owner.vendorId)).toBe(true);
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, owner.vendorId), eq(notificationEvents.type, "vendor.operator_action")));
  expect(notices).toHaveLength(1);
  const same = await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
    planKey: "enterprise",
  });
  expect(same.status).toBe(200);
  expect(await auditOf(owner.vendorId, "operator.action")).toHaveLength(1);
  const unknown = await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, {
    planKey: "nope",
  });
  expect(unknown.status).toBe(404);
  expect(
    (await lab.client.request(owner, "PUT", `/v1/cloud/operator/vendors/${owner.vendorId}/plan`, { planKey: "dev" }))
      .status,
  ).toBe(403);
});

test("a vendor that pays a subscription does not take a standard plan from the operator", async () => {
  const paying = await lab.vendorOn();
  await lab.subscribe(paying, "starter");
  const response = await lab.client.request(OPERATOR, "PUT", `/v1/cloud/operator/vendors/${paying.vendorId}/plan`, {
    planKey: "enterprise",
  });
  expect([response.status, codeOf(response)]).toEqual([409, "subscription_exists"]);
  const [plan] = await harness.db.select().from(vendorPlans).where(eq(vendorPlans.vendorId, paying.vendorId));
  expect(plan?.assignedBy).toBe("stripe");
  const [subscription] = await harness.db
    .select()
    .from(vendorSubscriptions)
    .where(eq(vendorSubscriptions.vendorId, paying.vendorId));
  expect(subscription?.status).toBe("active");
});

test("the operator starts the rotation of the data key of a vendor and a second one waits", async () => {
  const owner = await lab.vendorOn();
  const missing = await lab.client.request(
    OPERATOR,
    "POST",
    `/v1/cloud/operator/vendors/${owner.vendorId}/key-rotation`,
  );
  expect(missing.status).toBe(404);
  await harness.deps.secrets.seal(harness.db, { vendorId: owner.vendorId }, "secret", "test:aad");
  expect(await harness.db.select().from(vendorKek).where(eq(vendorKek.vendorId, owner.vendorId))).toHaveLength(1);
  const first = await lab.client.request(OPERATOR, "POST", `/v1/cloud/operator/vendors/${owner.vendorId}/key-rotation`);
  expect(first.status).toBe(200);
  const second = await lab.client.request(
    OPERATOR,
    "POST",
    `/v1/cloud/operator/vendors/${owner.vendorId}/key-rotation`,
  );
  expect([second.status, codeOf(second)]).toEqual([409, "key_rotation_in_progress"]);
  const [audit] = await auditOf(owner.vendorId, "operator.action");
  expect(audit?.data).toMatchObject({ action: "vendor.rotate_key" });
});

test("the reset of a second factor is for a member of that vendor and is recorded", async () => {
  const owner = await lab.vendorOn();
  const member = await harness.createUser({ vendorId: owner.vendorId, role: "developer", withTotp: true });
  const outsider = await harness.createUser({ vendorId: OPERATOR.vendorId, role: "developer", withTotp: true });
  const path = (userId: string) => `/v1/cloud/operator/vendors/${owner.vendorId}/users/${userId}/second-factor-reset`;
  const refused = await lab.client.request(OPERATOR, "POST", path(outsider.userId));
  expect(refused.status).toBe(404);
  expect(await harness.db.select().from(twoFactors).where(eq(twoFactors.userId, outsider.userId))).toHaveLength(1);
  const reset = await lab.client.request(OPERATOR, "POST", path(member.userId));
  expect(reset.status).toBe(200);
  expect(reset.json).toMatchObject({ email: member.email, removedTotp: true });
  expect(await harness.db.select().from(twoFactors).where(eq(twoFactors.userId, member.userId))).toHaveLength(0);
  const audit = await auditOf(owner.vendorId, "operator.action");
  expect(audit.some((row) => (row.data as Json).action === "user.reset_second_factor")).toBe(true);
  expect((await lab.client.request(owner, "POST", path(member.userId))).status).toBe(403);
});

test("the reset of a second factor is recorded and announced in every vendor of the user and never reaches an operator", async () => {
  const owner = await lab.vendorOn();
  const other = await lab.vendorOn();
  const member = await harness.createUser({ vendorId: owner.vendorId, role: "developer", withTotp: true });
  await harness.db
    .insert(memberships)
    .values({ id: "mem_reset_both", vendorId: other.vendorId, userId: member.userId, role: "viewer" });
  const path = (userId: string) => `/v1/cloud/operator/vendors/${owner.vendorId}/users/${userId}/second-factor-reset`;
  expect((await lab.client.request(OPERATOR, "POST", path(member.userId))).status).toBe(200);
  for (const vendorId of [owner.vendorId, other.vendorId]) {
    const audit = await auditOf(vendorId, "operator.action");
    expect(audit.map((row) => (row.data as Json).action)).toContain("user.reset_second_factor");
    const notices = await harness.db
      .select()
      .from(notificationEvents)
      .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.type, "vendor.operator_action")));
    expect(notices.length).toBeGreaterThan(0);
  }
  const operator = await harness.createUser({ vendorId: owner.vendorId, role: "admin", withTotp: true });
  await harness.db.update(users).set({ isInstanceOperator: true }).where(eq(users.id, operator.userId));
  const refused = await lab.client.request(OPERATOR, "POST", path(operator.userId));
  expect([refused.status, codeOf(refused)]).toEqual([403, "forbidden"]);
  expect(await harness.db.select().from(twoFactors).where(eq(twoFactors.userId, operator.userId))).toHaveLength(1);
});

test("the Turnstile secret is write-only: the console shows the site key and whether a secret is set", async () => {
  const before = await lab.client.request(OPERATOR, "GET", "/v1/cloud/operator/turnstile");
  expect(before.json).toMatchObject({ siteKey: null, isConfigured: false });
  const saved = await lab.client.request(OPERATOR, "PUT", "/v1/cloud/operator/turnstile", {
    siteKey: "0x4AAAAAAAexample",
    secret: "0x4AAAAAAAsecretvalue",
  });
  expect(saved.json).toEqual({ siteKey: "0x4AAAAAAAexample", isConfigured: true });
  expect(saved.text).not.toContain("secretvalue");
  const removed = await lab.client.request(OPERATOR, "DELETE", "/v1/cloud/operator/turnstile");
  expect(removed.json).toMatchObject({ isConfigured: false });
  const owner = await lab.vendorOn();
  expect((await lab.client.request(owner, "GET", "/v1/cloud/operator/turnstile")).status).toBe(403);
});

test("the detail of a vendor tells which members are operators of the instance", async () => {
  const owner = await lab.vendorOn();
  const operator = await harness.createUser({ vendorId: owner.vendorId, role: "admin", withTotp: true });
  await harness.db.update(users).set({ isInstanceOperator: true }).where(eq(users.id, operator.userId));
  const detail = await lab.client.request(OPERATOR, "GET", `/v1/cloud/operator/vendors/${owner.vendorId}`);
  expect(detail.status).toBe(200);
  const members = (detail.json as { members: { userId: string; isInstanceOperator: boolean }[] }).members;
  expect(members.find((member) => member.userId === operator.userId)?.isInstanceOperator).toBe(true);
  expect(
    members.filter((member) => member.userId !== operator.userId).every((member) => !member.isInstanceOperator),
  ).toBe(true);
});
