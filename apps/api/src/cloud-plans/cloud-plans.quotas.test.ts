import { beforeAll, expect, test } from "bun:test";
import { cloudPlans, cloudPlanVersions } from "@marquekey/db/cloud-plans";
import { customers } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { events } from "@marquekey/db/events";
import { instanceSettings } from "@marquekey/db/settings";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense, makeLicenseKey } from "@marquekey/db/testing/licenses.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { ensureTenantMember } from "@marquekey/db/testing/users.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { makeWebhook } from "@marquekey/db/testing/webhooks.factory";
import { webhookDeliveries } from "@marquekey/db/webhooks";
import { signInstanceRequest } from "@marquekey/format/sign";
import { addDays, SECONDS } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import {
  activationFixtures,
  licenseKeyHash,
  newInstance,
  newLicenseKey,
} from "../activations/testing/activations.fixtures.ts";
import { authenticateApiKey } from "../api-keys/api-keys.service.ts";
import { queueMail } from "../emails/emails.queue.ts";
import { sendQueuedEmails } from "../emails/emails.send.ts";
import { purgeExpiredEvents } from "../events/events.service.ts";
import type { FakeMail } from "../infra/testing/mail.fake.ts";
import { useHarness } from "../infra/testing.ts";
import { writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { sweepWebhooks } from "../webhooks/webhooks.deliver.ts";
import { changeVendorPlan, seedCloudPlans } from "./cloud-plans.service.ts";

const harness = useHarness("cloud_plans_quotas");
const random = seededRandom("cloud-plans-quotas");
const fixtures = activationFixtures(harness);
let planNumber = 0;

beforeAll(async () => {
  await harness.db.transaction((tx) => seedCloudPlans(tx, harness.clock.now()));
});

async function onPlanWith(vendorId: string, quotas: Record<string, number>) {
  planNumber += 1;
  const at = harness.clock.now();
  const planId = `cpl_01JB7P9K2AQ3XWZ4Y5V6T7S8Q${planNumber}`;
  await harness.db.insert(cloudPlans).values({
    id: planId,
    key: `quota-${planNumber}`,
    kind: "custom",
    name: `Quota ${planNumber}`,
    supportLevel: "contract",
    sla: "contract",
  });
  await harness.db.insert(cloudPlanVersions).values({
    id: `cpv_01JB7P9K2AQ3XWZ4Y5V6T7S8Q${planNumber}`,
    planId,
    maxActiveLicenses: 100,
    maxProducts: 10,
    maxUsers: 10,
    maxDomains: 0,
    quotas,
    applies: "immediate",
    effectiveFrom: addDays(at, -1),
  });
  await harness.db.transaction((tx) =>
    changeVendorPlan(tx, { type: "system" }, { vendorId, planId, assignedBy: "operator", reason: "operator", at }),
  );
}

test("API keys of a vendor share the requests per minute of its plan", async () => {
  const vendorId = fixtureId(random, "ven_");
  const headers = await harness.credentialHeaders({
    vendorId,
    mode: "test",
    resellerId: null,
    role: "admin",
    credential: "api_key",
  });
  const token = (headers.authorization ?? "").replace("Bearer ", "");
  await onPlanWith(vendorId, { "quotas.apiRequestsPerMinute": 3 });
  for (let index = 0; index < 3; index += 1) {
    await authenticateApiKey(harness.deps, token);
  }
  expect(await authenticateApiKey(harness.deps, token).catch((error: unknown) => error)).toMatchObject({
    code: "rate_limited",
  });
  harness.clock.advance(SECONDS.minute * 1000);
  expect((await authenticateApiKey(harness.deps, token)).vendorId).toBe(vendorId);
});

test("new activations of a product stop at the plan quota while refresh of running instances keeps working", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 10 } });
  await onPlanWith(setup.scope.vendorId, { "quotas.instanceRequestsPerMinutePerProduct": 1 });
  const first = await newInstance();
  const activate = async (instance: Awaited<ReturnType<typeof newInstance>>, ip: string) =>
    harness.request(
      null,
      "POST",
      "/v1/instance/activate",
      { request: (await fixtures.activationRequest(setup, instance)).token },
      { ip },
    );
  expect((await activate(first, "198.18.10.1")).status).toBe(201);
  const second = await activate(await newInstance(), "198.18.10.2");
  expect([second.status, (second.json as { code: string }).code]).toEqual([429, "rate_limited"]);
  expect((await activate(first, "198.18.10.3")).status).toBe(200);
  const headers = await signInstanceRequest({
    method: "POST",
    url: "http://localhost/v1/instance/refresh",
    body: "{}",
    license: setup.license.id,
    epoch: 0,
    jwk: first.key.jwk,
    privateKey: first.key.signingKey,
    now: fixtures.now(),
  });
  const refreshed = await harness.request(null, "POST", "/v1/instance/refresh", {}, { headers });
  expect(refreshed.status).toBe(200);
});

test("only a license that serves spends the activation quota of its product, and one license spends at most its own share", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 10 } });
  await onPlanWith(setup.scope.vendorId, { "quotas.instanceRequestsPerMinutePerProduct": 3 });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.activations.newPerLicensePerMinute", value: 2 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 2 } });
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, setup.license.customerId));
  if (!customer) {
    throw new Error("the customer fixture is missing");
  }
  const withKey = async (status: "active" | "revoked") => {
    const license = await makeLicense(setup.ctx, { plan: setup.plan, customer, status });
    const licenseKey = newLicenseKey();
    await makeLicenseKey(setup.ctx, { license, keyHash: licenseKeyHash(licenseKey) });
    return licenseKey;
  };
  let address = 0;
  const activate = async (licenseKey: string) => {
    address += 1;
    const { token } = await fixtures.activationRequest(setup, await newInstance(), { licenseKey });
    const response = await harness.request(
      null,
      "POST",
      "/v1/instance/activate",
      { request: token },
      { ip: `198.18.11.${address}` },
    );
    return [response.status, (response.json as { code?: string }).code];
  };
  const revoked = await withKey("revoked");
  for (let index = 0; index < 4; index += 1) {
    expect(await activate(revoked)).toEqual([409, "license_revoked"]);
  }
  expect(await activate(setup.licenseKey)).toEqual([201, undefined]);
  expect(await activate(setup.licenseKey)).toEqual([201, undefined]);
  expect(await activate(setup.licenseKey)).toEqual([429, "rate_limited"]);
  const other = await withKey("active");
  expect((await activate(other))[0]).toBe(201);
  expect(await activate(other)).toEqual([429, "rate_limited"]);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.activations.newPerLicensePerMinute"));
});

test("an activation rejected for a full license spends no activation quota", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 1 } });
  await onPlanWith(setup.scope.vendorId, { "quotas.instanceRequestsPerMinutePerProduct": 2 });
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, setup.license.customerId));
  if (!customer) {
    throw new Error("the customer fixture is missing");
  }
  let address = 0;
  const activate = async (licenseKey: string) => {
    address += 1;
    const { token } = await fixtures.activationRequest(setup, await newInstance(), { licenseKey });
    const response = await harness.request(
      null,
      "POST",
      "/v1/instance/activate",
      { request: token },
      { ip: `198.18.12.${address}` },
    );
    return [response.status, (response.json as { code?: string }).code];
  };
  expect(await activate(setup.licenseKey)).toEqual([201, undefined]);
  for (let index = 0; index < 3; index += 1) {
    expect(await activate(setup.licenseKey)).toEqual([409, "instance_limit_reached"]);
  }
  const withKey = async () => {
    const license = await makeLicense(setup.ctx, { plan: setup.plan, customer, status: "active" });
    const licenseKey = newLicenseKey();
    await makeLicenseKey(setup.ctx, { license, keyHash: licenseKeyHash(licenseKey) });
    return licenseKey;
  };
  expect(await activate(await withKey())).toEqual([201, undefined]);
  expect(await activate(await withKey())).toEqual([429, "rate_limited"]);
});

test("concurrent new activations of a product and of a license leave exactly their quotas", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 20 } });
  await onPlanWith(setup.scope.vendorId, { "quotas.instanceRequestsPerMinutePerProduct": 8 });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.activations.newPerLicensePerMinute", value: 3 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 3 } });
  try {
    const [customer] = await harness.db.select().from(customers).where(eq(customers.id, setup.license.customerId));
    if (!customer) {
      throw new Error("the customer fixture is missing");
    }
    const keys = [setup.licenseKey];
    for (let index = 0; index < 5; index += 1) {
      const license = await makeLicense(setup.ctx, { plan: setup.plan, customer, status: "active" });
      const licenseKey = newLicenseKey();
      await makeLicenseKey(setup.ctx, { license, keyHash: licenseKeyHash(licenseKey) });
      keys.push(licenseKey);
    }
    const tokens = await Promise.all(
      Array.from({ length: 30 }, async (_, index) => {
        const licenseKey = keys[index % keys.length] ?? "";
        return (await fixtures.activationRequest(setup, await newInstance(), { licenseKey })).token;
      }),
    );
    const responses = await Promise.all(
      tokens.map((token, index) =>
        harness.request(null, "POST", "/v1/instance/activate", { request: token }, { ip: `198.18.13.${index + 1}` }),
      ),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(8);
    expect(statuses.filter((status) => status === 429)).toHaveLength(22);
    const accepted = responses.filter((response, index) => index % keys.length === 0 && response.status === 201);
    expect(accepted.length).toBeLessThanOrEqual(3);
  } finally {
    await harness.db
      .delete(instanceSettings)
      .where(eq(instanceSettings.key, "cloud.activations.newPerLicensePerMinute"));
  }
}, 120_000);

test("concurrent new activations of one license stop at the quota of the license", async () => {
  const setup = await fixtures.licensed({ plan: { maxActivations: 20 } });
  await onPlanWith(setup.scope.vendorId, { "quotas.instanceRequestsPerMinutePerProduct": 100 });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.activations.newPerLicensePerMinute", value: 4 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 4 } });
  try {
    const tokens = await Promise.all(
      Array.from({ length: 15 }, async () => (await fixtures.activationRequest(setup, await newInstance())).token),
    );
    const responses = await Promise.all(
      tokens.map((token, index) =>
        harness.request(null, "POST", "/v1/instance/activate", { request: token }, { ip: `198.18.14.${index + 1}` }),
      ),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(4);
    expect(statuses.filter((status) => status === 429)).toHaveLength(11);
  } finally {
    await harness.db
      .delete(instanceSettings)
      .where(eq(instanceSettings.key, "cloud.activations.newPerLicensePerMinute"));
  }
}, 120_000);

test("webhook deliveries over the plan quota wait for the next minute without spending an attempt", async () => {
  const ctx = createFixtureContext(harness.sql, { seed: "quotas-webhooks", tenant: { mode: "live" } });
  await makeVendor(ctx);
  await makeProduct(ctx);
  await onPlanWith(ctx.tenant.vendorId, { "quotas.webhookDeliveriesPerMinute": 2 });
  const webhook = await makeWebhook(ctx);
  for (let index = 0; index < 3; index += 1) {
    await makeEvent(ctx, { at: harness.clock.now() });
  }
  await sweepWebhooks(harness.deps);
  const rows = await harness.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhook.id));
  const waiting = rows.filter((row) => row.attempts === 0);
  expect(rows.filter((row) => row.attempts === 1).length).toBe(2);
  expect(waiting.length).toBe(1);
  expect(waiting[0]?.status).toBe("pending");
  expect(waiting[0]?.nextAttemptAt?.getTime()).toBeGreaterThan(harness.clock.now().getTime());
});

test("only emails to people outside the vendor spend the monthly quota, and the one over it waits for the next month or a new plan without spending an attempt", async () => {
  const ctx = createFixtureContext(harness.sql, { seed: "quotas-emails", tenant: { mode: "live" } });
  await makeVendor(ctx);
  const vendorId = ctx.tenant.vendorId;
  const member = await ensureTenantMember(harness.sql, { vendorId, role: "admin" });
  await onPlanWith(vendorId, { "quotas.emailsPerMonth": 1 });
  await harness.db.transaction((tx) =>
    writeInstanceSecret(
      tx,
      harness.deps,
      "smtp",
      JSON.stringify({
        host: "smtp.instance.test",
        port: 587,
        security: "starttls",
        username: "inst",
        password: "instance-password",
        from: "Instance <noreply@instance.test>",
      }),
      harness.clock.now(),
    ),
  );
  const sent = (harness.deps.mail as FakeMail).sent;
  sent.length = 0;
  const queue = (to: string) =>
    harness.db.transaction((tx) =>
      queueMail(
        tx,
        harness.deps,
        { id: vendorId, mode: "live" },
        { to, subject: "Your key", text: "text", html: "<p>text</p>", replyTo: null, fromName: null, secrets: [] },
      ),
    );
  for (const to of [member.email, "one@buyer.test", member.email, "two@buyer.test"]) {
    await queue(to);
  }
  await sendQueuedEmails(harness.deps);
  const rowsOf = () => harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  const held = (await rowsOf()).filter((row) => row.status === "held_quota");
  expect((await rowsOf()).filter((row) => row.status === "sent").length).toBe(3);
  expect(held.map((row) => [row.attempts, row.lastError, row.countsTowardQuota])).toEqual([[0, null, true]]);
  const now = harness.clock.now();
  expect(held[0]?.nextAttemptAt).toEqual(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)));
  expect(sent.length).toBe(3);

  await queue(member.email);
  await sendQueuedEmails(harness.deps);
  expect(sent.length).toBe(4);
  expect((await rowsOf()).filter((row) => row.status === "held_quota").length).toBe(1);

  await onPlanWith(vendorId, { "quotas.emailsPerMonth": 5 });
  await sendQueuedEmails(harness.deps);
  expect((await rowsOf()).every((row) => row.status === "sent")).toBe(true);
  expect(sent.length).toBe(5);
});

test("events are kept for the retention days of the plan of the vendor", async () => {
  const ctx = createFixtureContext(harness.sql, { seed: "quotas-events", tenant: { mode: "live" } });
  await makeVendor(ctx);
  await makeProduct(ctx);
  await onPlanWith(ctx.tenant.vendorId, { "events.retentionDays": 90 });
  const now = harness.clock.now();
  const old = await makeEvent(ctx, { at: addDays(now, -100) });
  const recent = await makeEvent(ctx, { at: addDays(now, -10) });
  await purgeExpiredEvents(harness.deps);
  const kept = await harness.db.select({ id: events.id }).from(events).where(eq(events.vendorId, ctx.tenant.vendorId));
  expect(kept.map((row) => row.id)).toContain(recent.id);
  expect(kept.map((row) => row.id)).not.toContain(old.id);
});
