import { expect, test } from "bun:test";
import { events } from "@marquekey/db/events";
import { instanceSecrets } from "@marquekey/db/instance";
import { settingChanges } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { vendorSetting } from "../infra/settings.ts";
import type { FakeMail } from "../infra/testing/mail.fake.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const harness = useHarness("settings");
const random = seededRandom("settings");
const mail = () => harness.deps.mail as FakeMail;

const as = (role: TestPrincipal["role"], extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
  vendorId: fixtureId(random, "ven_"),
  mode: "test",
  resellerId: null,
  role,
  ...extra,
});

interface Item {
  name: string;
  value: unknown;
  isDefault: boolean;
  schema: { minimum?: number; maximum?: number };
}

const item = (json: unknown, key: string) =>
  (json as { settings: Item[] }).settings.find((entry) => entry.name === key);

test("the vendor settings list every vendor key with its default and its range", async () => {
  const response = await harness.request(as("viewer"), "GET", "/v1/settings");
  expect(response.status).toBe(200);
  const retention = item(response.json, "events.retentionDays");
  expect(retention).toMatchObject({ value: 365, isDefault: true, schema: { minimum: 90, maximum: 730 } });
  expect(item(response.json, "idempotency.ttlSeconds")).toBeUndefined();
});

test("an admin changes a vendor setting inside its range; the change is audited and read back", async () => {
  const admin = as("admin");
  const response = await harness.request(admin, "PATCH", "/v1/settings", {
    changes: [{ name: "events.retentionDays", value: 400 }],
  });
  expect(response.status).toBe(200);
  expect(item(response.json, "events.retentionDays")).toMatchObject({ value: 400, isDefault: false });
  expect(await vendorSetting(harness.db, admin.vendorId, "events.retentionDays")).toBe(400);
  const changes = await harness.db.select().from(settingChanges).where(eq(settingChanges.vendorId, admin.vendorId));
  expect(changes.map((change) => [change.key, change.new])).toEqual([["events.retentionDays", 400]]);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, admin.vendorId), eq(events.action, "settings.updated")));
  expect(recorded).toHaveLength(1);
});

test("a value outside the range, an unknown key, an instance key or a read-only key is rejected", async () => {
  const admin = as("admin");
  for (const change of [
    { name: "events.retentionDays", value: 89 },
    { name: "events.retentionDays", value: 731 },
    { name: "events.retentionDays", value: "400" },
    { name: "nope.unknown", value: 1 },
    { name: "idempotency.ttlSeconds", value: 3_600 },
  ]) {
    const response = await harness.request(admin, "PATCH", "/v1/settings", { changes: [change] });
    expect(response.status).toBe(400);
  }
  expect(await vendorSetting(harness.db, admin.vendorId, "events.retentionDays")).toBe(365);
  const readOnly = await harness.request(as("owner", { isOperator: true }), "PATCH", "/v1/settings/instance", {
    changes: [{ name: "instance.profile", value: "cloud" }],
  });
  expect(readOnly.status).toBe(400);
});

test("a developer reads but does not change vendor settings, and an API key does neither", async () => {
  const developer = as("developer");
  expect((await harness.request(developer, "GET", "/v1/settings")).status).toBe(200);
  const write = await harness.request(developer, "PATCH", "/v1/settings", {
    changes: [{ name: "events.retentionDays", value: 400 }],
  });
  expect(write.status).toBe(403);
  expect((await harness.request(as("owner", { credential: "api_key" }), "GET", "/v1/settings")).status).toBe(403);
});

test("only the operator reads and changes instance settings, inside their range", async () => {
  expect((await harness.request(as("owner"), "GET", "/v1/settings/instance")).status).toBe(403);
  const operator = as("owner", { isOperator: true });
  const list = await harness.request(operator, "GET", "/v1/settings/instance");
  expect(list.status).toBe(200);
  expect((list.json as { publicUrl: string }).publicUrl).toBe(harness.config.MARQUEKEY_PUBLIC_URL);
  const outside = await harness.request(operator, "PATCH", "/v1/settings/instance", {
    changes: [{ name: "idempotency.ttlSeconds", value: 73 * 3_600 }],
  });
  expect(outside.status).toBe(400);
  const inside = await harness.request(operator, "PATCH", "/v1/settings/instance", {
    changes: [{ name: "idempotency.ttlSeconds", value: 48 * 3_600 }],
  });
  expect(item(inside.json, "idempotency.ttlSeconds")?.value).toBe(48 * 3_600);
  await harness.request(operator, "PATCH", "/v1/settings/instance", {
    changes: [{ name: "idempotency.ttlSeconds", value: 24 * 3_600 }],
  });
});

test("the SMTP password is write-only, sealed with the instance data key and kept when not sent", async () => {
  const operator = as("owner", { isOperator: true });
  const input = {
    host: "smtp.example.com",
    port: 587,
    security: "starttls",
    username: "mailer",
    password: "smtp-password-value",
    from: "Licenses <licenses@example.com>",
  };
  const saved = await harness.request(operator, "PUT", "/v1/settings/email", input);
  expect(saved.status).toBe(200);
  expect(saved.text).not.toContain("smtp-password-value");
  expect(saved.json).toMatchObject({ isConfigured: true, hasStoredCredential: true, username: "mailer" });
  const [row] = await harness.db.select().from(instanceSecrets).where(eq(instanceSecrets.name, "smtp"));
  expect(row?.valueEnc).toMatch(/^v2\./);
  const { password: _, ...withoutPassword } = input;
  const kept = await harness.request(operator, "PUT", "/v1/settings/email", { ...withoutPassword, port: 465 });
  expect(kept.json).toMatchObject({ port: 465, hasStoredCredential: true });
  const audit = await harness.db.select().from(settingChanges).where(eq(settingChanges.key, "email.smtp"));
  expect(JSON.stringify(audit)).not.toContain("smtp-password-value");
  expect((await harness.request(as("owner"), "GET", "/v1/settings/email")).status).toBe(403);
});

test("vendor settings act in live: a CLI session limited to test cannot change them, one with live can", async () => {
  const change = { changes: [{ name: "events.retentionDays", value: 500 }] };
  const testOnly = as("owner", { credential: "cli", modeMax: "test" });
  expect((await harness.request(testOnly, "GET", "/v1/settings")).status).toBe(200);
  expect((await harness.request(testOnly, "PATCH", "/v1/settings", change)).status).toBe(403);
  expect(await vendorSetting(harness.db, testOnly.vendorId, "events.retentionDays")).toBe(365);
  const live = as("owner", { credential: "cli", modeMax: "live" });
  expect((await harness.request(live, "PATCH", "/v1/settings", change)).status).toBe(200);
});

test("each setting carries its translated label and group from the catalog", async () => {
  const response = await harness.request(as("viewer"), "GET", "/v1/settings", undefined, {
    headers: { "accept-language": "en" },
  });
  const retention = (response.json as { settings: { name: string; label: string; group: string }[] }).settings.find(
    (entry) => entry.name === "events.retentionDays",
  );
  expect(retention).toMatchObject({ label: "Keep events for", group: "Organization" });
});

test("changing the SMTP host, security or user asks for the password again; instance changes are recorded as events", async () => {
  const operator = as("owner", { isOperator: true });
  const input = {
    host: "smtp.one.example",
    port: 587,
    security: "starttls",
    username: "mailer",
    password: "first-password",
    from: "Licenses <licenses@example.com>",
  };
  expect((await harness.request(operator, "PUT", "/v1/settings/email", input)).status).toBe(200);
  const { password: _, ...withoutPassword } = input;
  const moved = await harness.request(operator, "PUT", "/v1/settings/email", {
    ...withoutPassword,
    host: "smtp.two.example",
  });
  expect(moved.status).toBe(400);
  expect((moved.json as { setting: string }).setting).toBe("password");
  const renamed = await harness.request(operator, "PUT", "/v1/settings/email", {
    ...withoutPassword,
    username: "other",
  });
  expect(renamed.status).toBe(400);
  const unencrypted = await harness.request(operator, "PUT", "/v1/settings/email", {
    ...withoutPassword,
    security: "none",
  });
  expect(unencrypted.status).toBe(400);
  expect(unencrypted.json).toMatchObject({ code: "invalid_request", setting: "password" });
  await harness.request(operator, "PATCH", "/v1/settings/instance", {
    changes: [{ name: "idempotency.ttlSeconds", value: 7_200 }],
  });
  const recorded = await harness.db
    .select({ action: events.action })
    .from(events)
    .where(eq(events.vendorId, operator.vendorId));
  expect(recorded.map((row) => row.action)).toEqual(
    expect.arrayContaining(["email_settings.updated", "instance_settings.updated"]),
  );
});

test("the operator sends a test email to themselves with the saved server, and it needs a saved server first", async () => {
  const operator = as("owner", { isOperator: true });
  await harness.db.delete(instanceSecrets).where(eq(instanceSecrets.name, "smtp"));
  const before = await harness.request(operator, "POST", "/v1/settings/email/test");
  expect(before.status).toBe(400);
  const input = {
    host: "smtp.example.com",
    port: 587,
    security: "starttls",
    username: "mailer",
    password: "smtp-password-value",
    from: "Licenses <licenses@example.com>",
  };
  expect((await harness.request(operator, "PUT", "/v1/settings/email", input)).status).toBe(200);
  const sent = await harness.request(operator, "POST", "/v1/settings/email/test");
  expect(sent.status).toBe(200);
  const last = mail().sent.at(-1);
  expect(last?.mail.to).toBe((sent.json as { to: string }).to);
  expect(last?.mail.from.address).toBe("licenses@example.com");
  expect(last?.endpoint.host).toBe("smtp.example.com");
  expect(sent.text).not.toContain("smtp-password-value");
  mail().failure = new Error("connection refused");
  const failed = await harness.request(operator, "POST", "/v1/settings/email/test");
  mail().failure = null;
  expect(failed.status).toBe(400);
  expect(failed.text).toContain("connection refused");
  expect((await harness.request(as("owner"), "POST", "/v1/settings/email/test")).status).toBe(403);
});
