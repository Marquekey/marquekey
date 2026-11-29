import { expect, test } from "bun:test";
import { emailOutbox } from "@marquekey/db/emails";
import { events } from "@marquekey/db/events";
import { notificationEvents } from "@marquekey/db/notifications";
import { salesContacts } from "@marquekey/db/sales-contacts";
import { instanceSettings } from "@marquekey/db/settings";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { publicShop, setBrandContact } from "../links/testing/links.fixtures.ts";
import { ownerOf } from "../prices/testing/store-pricing.fixtures.ts";

const harness = useHarness("sales_contacts");
const vendorId = fixtureId(seededRandom("sales_contacts"), "ven_");

let addresses = 0;
const freshIp = () => `198.51.100.${++addresses}`;

const REQUEST = {
  name: "Ada Lovelace",
  email: "ada@globex.test",
  company: "Globex",
  message: "We need 20 seats and SSO.",
  planHint: "business",
};

async function shop(extra: Parameters<typeof publicShop>[2] = {}) {
  const base = await publicShop(harness, vendorId, { contactSalesEnabled: true, ...extra });
  const contact = (body: Record<string, unknown> = REQUEST, ip = freshIp()) =>
    base.post(`/v1/public/products/${base.slug}/sales-contacts`, body, ip);
  return { ...base, contact };
}

const rowsOf = (productId: string) =>
  harness.db.select().from(salesContacts).where(eq(salesContacts.productId, productId));

test("a request is saved in the mode of the host and reaches the event, the bell and the listed emails", async () => {
  const shopped = await shop({ contactSales: { emails: ["Sales@Acme.test", "boss@acme.test"] } });
  const response = await shopped.contact({ ...REQUEST, instance: "A".repeat(43) });
  expect(response.status).toBe(202);
  expect(response.json).toEqual({ received: true });
  const [row, ...others] = await rowsOf(shopped.productId);
  expect(others).toHaveLength(0);
  expect(row).toMatchObject({
    vendorId,
    mode: "test",
    email: "ada@globex.test",
    name: "Ada Lovelace",
    company: "Globex",
    message: "We need 20 seats and SSO.",
    planHint: "business",
    instanceJkt: "A".repeat(43),
    status: "new",
  });
  expect(row?.ipTruncated).toMatch(/^198\.51\.100\.0$/);
  const recorded = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "sales.contact_requested")));
  expect(recorded).toHaveLength(1);
  expect(recorded[0]).toMatchObject({ productId: shopped.productId, mode: "test", actorType: "system" });
  expect(recorded[0]?.data).toMatchObject({ salesContactId: row?.id, email: "ada@globex.test" });
  const notices = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.type, "sales.contact_received")));
  expect(notices.map((notice) => notice.subjectRef)).toEqual([row?.id as string]);
  const mails = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  expect(mails.length).toBeGreaterThanOrEqual(2);
});

test("without listed emails the request goes to the support email of the brand", async () => {
  const shopped = await shop();
  const before = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  await setBrandContact(harness, shopped.owner, { supportEmail: "help@acme.test" });
  expect((await shopped.contact()).status).toBe(202);
  const after = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  expect(after.length - before.length).toBe(1);
});

test("a filled honeypot looks accepted and stores nothing", async () => {
  const shopped = await shop({ contactSales: { emails: ["sales@acme.test"] } });
  const before = await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId));
  const response = await shopped.contact({ ...REQUEST, website: "https://spam.example" });
  expect(response.status).toBe(202);
  expect(response.json).toEqual({ received: true });
  expect(await rowsOf(shopped.productId)).toHaveLength(0);
  expect(await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, vendorId))).toHaveLength(
    before.length,
  );
});

test("with the switch off the form answers 409 and saves nothing", async () => {
  const shopped = await shop({ contactSalesEnabled: false });
  const response = await shopped.contact();
  expect(response.status).toBe(409);
  expect(response.json).toMatchObject({ code: "contact_sales_disabled" });
  expect(await rowsOf(shopped.productId)).toHaveLength(0);
});

test("the mode comes from the host, never from the body, and an unknown product is not found", async () => {
  const shopped = await shop();
  const asLive = await shopped.post(`/v1/public/products/${shopped.slug}/sales-contacts`, REQUEST, freshIp());
  expect(asLive.status).toBe(202);
  const forged = await shopped.post(
    `/v1/public/products/${shopped.slug}/sales-contacts`,
    { ...REQUEST, mode: "live" },
    freshIp(),
  );
  expect(forged.status).toBe(400);
  expect((await shopped.post("/v1/public/products/nope/sales-contacts", REQUEST, freshIp())).status).toBe(404);
  expect((await rowsOf(shopped.productId)).every((row) => row.mode === "test")).toBe(true);
});

test("a bad email or an empty name is refused", async () => {
  const shopped = await shop();
  const badEmail = await shopped.contact({ ...REQUEST, email: "not-an-email" });
  expect(badEmail.status).toBe(400);
  expect(badEmail.json).toMatchObject({ code: "invalid_request", setting: "email" });
  expect((await shopped.contact({ ...REQUEST, name: "   " })).status).toBe(400);
  expect(await rowsOf(shopped.productId)).toHaveLength(0);
});

test("an address that asks too often is limited and another address is not", async () => {
  const shopped = await shop();
  await harness.db.insert(instanceSettings).values({ key: "salesContacts.maxPerIpPerHour", value: 2 });
  try {
    const ip = "192.0.2.200";
    expect((await shopped.contact(REQUEST, ip)).status).toBe(202);
    expect((await shopped.contact(REQUEST, ip)).status).toBe(202);
    const limited = await shopped.contact(REQUEST, ip);
    expect(limited.status).toBe(429);
    expect(limited.json).toMatchObject({ code: "sales_contact_rate_limited" });
    expect((limited.json as { retryAfter: number }).retryAfter).toBeGreaterThan(0);
    expect((await shopped.contact(REQUEST, "192.0.2.201")).status).toBe(202);
    harness.clock.advance(3_600_000);
    expect((await shopped.contact(REQUEST, ip)).status).toBe(202);
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "salesContacts.maxPerIpPerHour"));
  }
});

async function savedContact(shopped: Awaited<ReturnType<typeof shop>>, extra: Record<string, unknown> = {}) {
  const response = await shopped.contact({ ...REQUEST, ...extra });
  expect(response.status).toBe(202);
  const rows = await rowsOf(shopped.productId);
  return rows.at(-1) as (typeof rows)[number];
}

test("the vendor lists the saved requests, filters them by status and marks one as handled", async () => {
  const shopped = await shop();
  const first = await savedContact(shopped);
  const second = await savedContact(shopped, { email: "grace@globex.test", name: "Grace" });
  const listed = await harness.request(shopped.owner, "GET", `/v1/sales-contacts?productId=${shopped.productId}`);
  expect(listed.status).toBe(200);
  const data = (listed.json as { data: { id: string; status: string; email: string; message: string }[] }).data;
  expect(data.map((item) => item.id).sort()).toEqual([first.id, second.id].sort());
  expect(data[0]?.message).toBe(REQUEST.message);
  const patched = await harness.request(shopped.owner, "PATCH", `/v1/sales-contacts/${first.id}`, {
    status: "handled",
  });
  expect(patched.status).toBe(200);
  expect(patched.json).toMatchObject({ id: first.id, status: "handled" });
  const handled = await harness.request(
    shopped.owner,
    "GET",
    `/v1/sales-contacts?status=handled&productId=${shopped.productId}`,
  );
  expect((handled.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([first.id]);
  const fresh = await harness.request(
    shopped.owner,
    "GET",
    `/v1/sales-contacts?status=new&productId=${shopped.productId}`,
  );
  expect((fresh.json as { data: { id: string }[] }).data.map((item) => item.id)).toEqual([second.id]);
  const handledEvents = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "sales_contact.handled")));
  expect(handledEvents).toHaveLength(1);
  expect(
    (await harness.request(shopped.owner, "PATCH", `/v1/sales-contacts/${first.id}`, { status: "bad" })).status,
  ).toBe(400);
});

test("another vendor and a reseller see nothing and a viewer cannot read", async () => {
  const shopped = await shop();
  const row = await savedContact(shopped);
  const other = ownerOf(fixtureId(seededRandom("sales_contacts_other"), "ven_"));
  const foreign = await harness.request(other, "PATCH", `/v1/sales-contacts/${row.id}`, { status: "handled" });
  expect(foreign.status).toBe(404);
  const missing = await harness.request(shopped.owner, "PATCH", `/v1/sales-contacts/slc_missing`, {
    status: "handled",
  });
  expect(missing.status).toBe(foreign.status);
  const viewer = { ...shopped.owner, role: "viewer" as const };
  expect((await harness.request(viewer, "GET", "/v1/sales-contacts")).status).toBe(403);
  const support = { ...shopped.owner, role: "support" as const };
  expect((await harness.request(support, "GET", "/v1/sales-contacts")).status).toBe(200);
  expect((await harness.request(support, "PATCH", `/v1/sales-contacts/${row.id}`, { status: "handled" })).status).toBe(
    403,
  );
});

test("the deletion anonymizes the request, its notice and keeps the row", async () => {
  const shopped = await shop();
  const row = await savedContact(shopped);
  const sales = { ...shopped.owner, role: "sales" as const };
  expect((await harness.request(sales, "DELETE", `/v1/sales-contacts/${row.id}`)).status).toBe(403);
  const deleted = await harness.request(shopped.owner, "DELETE", `/v1/sales-contacts/${row.id}`);
  expect(deleted.status).toBe(200);
  const [after] = await harness.db.select().from(salesContacts).where(eq(salesContacts.id, row.id));
  expect(after).toMatchObject({ email: "", name: "", company: null, message: null, planHint: null });
  expect(after?.anonymizedAt).not.toBeNull();
  const [notice] = await harness.db
    .select()
    .from(notificationEvents)
    .where(and(eq(notificationEvents.vendorId, vendorId), eq(notificationEvents.subjectRef, row.id)));
  expect(notice?.subjectName).toBe("");
  expect(notice?.data).toMatchObject({ email: "", company: null, planHint: null });
  const audit = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "sales_contact.anonymized")));
  expect(audit).toHaveLength(1);
  expect((await harness.request(shopped.owner, "DELETE", `/v1/sales-contacts/${row.id}`)).status).toBe(200);
});
