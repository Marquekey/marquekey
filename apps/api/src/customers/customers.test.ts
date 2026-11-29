import { expect, test } from "bun:test";
import { contacts, customers } from "@marquekey/db/customers";
import { events } from "@marquekey/db/events";
import { instanceSettings } from "@marquekey/db/settings";
import { makeContact, makeCustomer } from "@marquekey/db/testing/customers.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePaymentLink } from "@marquekey/db/testing/payment-links.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { eq } from "drizzle-orm";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("customers");
const harness = useHarness("customers");

interface CustomerBody {
  id: string;
  name: string;
  externalRef: string | null;
  archivedAt: string | null;
  contacts: { id: string; email: string; locale: string; portalRole: string }[];
}

let counter = 0;
function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    ...extra,
  });
  return { vendorId, owner };
}

function contextOf(vendorId: string, productId?: string) {
  return createFixtureContext(harness.sql, {
    seed: `customers:${counter++}`,
    tenant: { vendorId, mode: "test", ...(productId ? { productId } : {}) },
  });
}

test("a customer is created with its contacts: the first one manages the portal and the locale defaults", async () => {
  const { owner } = tenant();
  const created = await harness.request(owner(), "POST", "/v1/customers", {
    name: "Globex",
    externalRef: "crm-1",
    contacts: [
      { email: "ops@globex.test", name: "Ops" },
      { email: "cfo@globex.test", locale: "es" },
    ],
  });
  expect(created.status).toBe(201);
  const customer = created.json as CustomerBody;
  expect(customer.contacts.map((contact) => [contact.email, contact.portalRole, contact.locale])).toEqual([
    ["ops@globex.test", "manager", "en"],
    ["cfo@globex.test", "viewer", "es"],
  ]);
  const got = await harness.request(owner(), "GET", `/v1/customers/${customer.id}`);
  expect(got.json).toMatchObject({ id: customer.id, name: "Globex", externalRef: "crm-1" });
  const logged = await harness.db.select().from(events).where(eq(events.action, "customer.created"));
  expect(logged[0]).toMatchObject({ customerId: customer.id, mode: "test", productId: null });
});

test("duplicate emails and duplicate external references are refused", async () => {
  const { owner } = tenant();
  const same = await harness.request(owner(), "POST", "/v1/customers", {
    name: "Dup",
    contacts: [{ email: "A@x.test" }, { email: "a@x.test" }],
  });
  expect(same.json).toMatchObject({ code: "contact_exists", setting: "contacts" });
  const first = await harness.request(owner(), "POST", "/v1/customers", { name: "One", externalRef: "same" });
  expect(first.status).toBe(201);
  const second = await harness.request(owner(), "POST", "/v1/customers", { name: "Two", externalRef: "same" });
  expect(second.status).toBe(409);
  expect(second.json).toMatchObject({ code: "customer_exists", setting: "externalRef" });
  const id = (first.json as CustomerBody).id;
  const added = await harness.request(owner(), "POST", `/v1/customers/${id}/contacts`, { email: "me@x.test" });
  expect(added.status).toBe(201);
  const repeated = await harness.request(owner(), "POST", `/v1/customers/${id}/contacts`, { email: "ME@x.test" });
  expect(repeated.status).toBe(409);
  expect(repeated.json).toMatchObject({ code: "contact_exists", setting: "email" });
  const other = await harness.request(owner(), "POST", "/v1/customers", { name: "Three", externalRef: "other" });
  const edited = await harness.request(owner(), "PATCH", `/v1/customers/${(other.json as CustomerBody).id}`, {
    externalRef: "same",
  });
  expect(edited.status).toBe(409);
  expect(edited.json).toMatchObject({ code: "customer_exists", setting: "externalRef" });
});

test("contacts are listed, added and deleted with their events", async () => {
  const { owner } = tenant();
  const customer = (await harness.request(owner(), "POST", "/v1/customers", { name: "Contacts" })).json as CustomerBody;
  const first = (
    await harness.request(owner(), "POST", `/v1/customers/${customer.id}/contacts`, {
      email: "one@x.test",
    })
  ).json as { id: string; portalRole: string };
  const second = (
    await harness.request(owner(), "POST", `/v1/customers/${customer.id}/contacts`, {
      email: "two@x.test",
    })
  ).json as { id: string; portalRole: string };
  expect([first.portalRole, second.portalRole]).toEqual(["manager", "viewer"]);
  const listed = await harness.request(owner(), "GET", `/v1/customers/${customer.id}/contacts`);
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  expect((await harness.request(owner(), "DELETE", `/v1/contacts/${first.id}`)).status).toBe(204);
  expect((await harness.request(owner(), "DELETE", `/v1/contacts/${first.id}`)).status).toBe(404);
  const rows = await harness.db.select().from(contacts).where(eq(contacts.customerId, customer.id));
  expect(rows.map((row) => row.id)).toEqual([second.id]);
  const logged = await harness.db.select().from(events).where(eq(events.action, "contact.deleted"));
  expect(logged).toHaveLength(1);
});

test("the number of contacts is a setting", async () => {
  const { owner } = tenant();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "customers.maxContacts", value: 2 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 2 } });
  try {
    const refused = await harness.request(owner(), "POST", "/v1/customers", {
      name: "Many",
      contacts: [{ email: "a@x.test" }, { email: "b@x.test" }, { email: "c@x.test" }],
    });
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: "invalid_request" });
  } finally {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "customers.maxContacts"));
  }
});

test("customers are edited, archived, searched and listed by name", async () => {
  const { owner } = tenant();
  for (const name of ["Charlie", "Alpha", "Bravo"]) {
    await harness.request(owner(), "POST", "/v1/customers", {
      name,
      contacts: [{ email: `${name.toLowerCase()}@mail.test` }],
    });
  }
  const first = await harness.request(owner(), "GET", "/v1/customers?limit=2");
  const page = first.json as { data: CustomerBody[]; nextCursor: string };
  expect(page.data.map((item) => item.name)).toEqual(["Alpha", "Bravo"]);
  const second = await harness.request(owner(), "GET", `/v1/customers?limit=2&cursor=${page.nextCursor}`);
  expect((second.json as { data: CustomerBody[] }).data.map((item) => item.name)).toEqual(["Charlie"]);
  const byEmail = await harness.request(owner(), "GET", "/v1/customers?q=bravo@mail");
  expect((byEmail.json as { data: CustomerBody[] }).data.map((item) => item.name)).toEqual(["Bravo"]);
  const bravo = page.data[1] as CustomerBody;
  const patched = await harness.request(owner(), "PATCH", `/v1/customers/${bravo.id}`, {
    name: "Bravo Inc",
    notes: "vip",
  });
  expect(patched.json).toMatchObject({ name: "Bravo Inc", notes: "vip" });
  const archived = await harness.request(owner(), "POST", `/v1/customers/${bravo.id}/archive`);
  expect((archived.json as CustomerBody).archivedAt).not.toBeNull();
  const visible = await harness.request(owner(), "GET", "/v1/customers");
  expect((visible.json as { data: CustomerBody[] }).data.map((item) => item.name)).toEqual(["Alpha", "Charlie"]);
  const only = await harness.request(owner(), "GET", "/v1/customers?archived=only");
  expect((only.json as { data: CustomerBody[] }).data.map((item) => item.id)).toEqual([bravo.id]);
  const back = await harness.request(owner(), "POST", `/v1/customers/${bravo.id}/unarchive`);
  expect((back.json as CustomerBody).archivedAt).toBeNull();
  const actions = (await harness.db.select().from(events)).map((event) => event.action);
  expect(actions).toEqual(expect.arrayContaining(["customer.updated", "customer.archived", "customer.unarchived"]));
});

test("a customer is deleted only without licenses", async () => {
  const { vendorId, owner } = tenant();
  await makeVendor(contextOf(vendorId));
  const ctx = contextOf(vendorId);
  await makeProduct(ctx);
  const plan = await makePlan(ctx);
  const used = await makeCustomer(ctx);
  await makeLicense(ctx, { plan, customer: used });
  const refused = await harness.request(owner(), "DELETE", `/v1/customers/${used.id}`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "customer_has_licenses" });
  const free = (
    await harness.request(owner(), "POST", "/v1/customers", {
      name: "Free",
      contacts: [{ email: "free@x.test" }],
    })
  ).json as CustomerBody;
  expect((await harness.request(owner(), "DELETE", `/v1/customers/${free.id}`)).status).toBe(204);
  expect(await harness.db.select().from(customers).where(eq(customers.id, free.id))).toEqual([]);
  expect(await harness.db.select().from(contacts).where(eq(contacts.customerId, free.id))).toEqual([]);
  const logged = await harness.db.select().from(events).where(eq(events.action, "customer.deleted"));
  expect(logged).toHaveLength(1);
});

test("customers of another vendor or mode answer 404 like ones that do not exist", async () => {
  const { owner } = tenant();
  const mine = (await harness.request(owner(), "POST", "/v1/customers", { name: "Mine" })).json as CustomerBody;
  const stranger = tenant().owner();
  const foreign = await harness.request(stranger, "GET", `/v1/customers/${mine.id}`);
  const ghost = await harness.request(stranger, "GET", `/v1/customers/${fixtureId(random, "cus_")}`);
  expect(foreign.status).toBe(404);
  expect(foreign.json).toEqual(ghost.json);
  const live = await harness.request(owner({ mode: "live" }), "GET", `/v1/customers/${mine.id}`);
  expect(live.status).toBe(404);
  expect((await harness.request(owner({ mode: "live" }), "GET", "/v1/customers")).json).toMatchObject({ data: [] });
});

test("a key limited to some products sees only the customers licensed on its products", async () => {
  const { vendorId, owner } = tenant();
  await makeVendor(contextOf(vendorId));
  const mineCtx = contextOf(vendorId);
  await makeProduct(mineCtx);
  const theirsCtx = contextOf(vendorId);
  await makeProduct(theirsCtx);
  const mine = await makeCustomer(mineCtx, { name: "Mine" });
  const theirs = await makeCustomer(theirsCtx, { name: "Theirs" });
  const bare = await makeCustomer(mineCtx, { name: "Bare" });
  await makeLicense(mineCtx, { plan: await makePlan(mineCtx), customer: mine });
  await makeLicense(theirsCtx, { plan: await makePlan(theirsCtx), customer: theirs });
  const created = await harness.request(owner(), "POST", "/v1/api-keys", {
    name: "limited",
    scopes: ["customers:read"],
    productIds: [mineCtx.tenant.productId],
  });
  const headers = { authorization: `Bearer ${(created.json as { secret: string }).secret}` };
  const listed = await harness.request(null, "GET", "/v1/customers", undefined, { headers });
  expect((listed.json as { data: CustomerBody[] }).data.map((item) => item.id)).toEqual([mine.id]);
  expect((await harness.request(null, "GET", `/v1/customers/${bare.id}`, undefined, { headers })).status).toBe(404);
  expect((await harness.request(null, "GET", `/v1/customers/${theirs.id}`, undefined, { headers })).status).toBe(404);
});

test("a key limited to some products creates customers but edits only the ones it created or that it licenses", async () => {
  const { vendorId, owner } = tenant();
  await makeVendor(contextOf(vendorId));
  const mineCtx = contextOf(vendorId);
  await makeProduct(mineCtx);
  const bare = await makeCustomer(mineCtx, { name: "Bare" });
  const created = await harness.request(owner(), "POST", "/v1/api-keys", {
    name: "limited",
    scopes: ["customers:read", "customers:write"],
    productIds: [mineCtx.tenant.productId],
  });
  const headers = { authorization: `Bearer ${(created.json as { secret: string }).secret}` };
  const call = (method: string, path: string, body?: unknown) => harness.request(null, method, path, body, { headers });
  expect((await call("PATCH", `/v1/customers/${bare.id}`, { name: "Hijacked" })).status).toBe(404);
  expect((await call("DELETE", `/v1/customers/${bare.id}`)).status).toBe(404);
  const own = (await call("POST", "/v1/customers", { name: "Own" })).json as CustomerBody;
  expect((await call("PATCH", `/v1/customers/${own.id}`, { name: "Own 2" })).status).toBe(200);
  expect((await call("GET", `/v1/customers/${own.id}`)).status).toBe(200);
  const listed = await call("GET", "/v1/customers");
  expect((listed.json as { data: CustomerBody[] }).data.map((item) => item.id)).toEqual([own.id]);
});

test("a contact that a payment link is addressed to is not deleted", async () => {
  const { vendorId, owner } = tenant();
  await makeVendor(contextOf(vendorId));
  const ctx = contextOf(vendorId);
  await makeProduct(ctx);
  const customer = await makeCustomer(ctx);
  const contact = await makeContact(ctx, { customer });
  await makePaymentLink(ctx, { customer, contact });
  const refused = await harness.request(owner(), "DELETE", `/v1/contacts/${contact.id}`);
  expect(refused.status).toBe(409);
  expect(refused.json).toMatchObject({ code: "contact_in_use" });
});
