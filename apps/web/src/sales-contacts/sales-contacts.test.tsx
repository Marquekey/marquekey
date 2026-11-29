import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { Role } from "../infra/session.ts";
import { infinite, render, seedMe } from "../infra/testing.tsx";
import type { StoreCustomer } from "../privacy/privacy.queries.ts";
import type { SalesContact } from "./sales-contacts.queries.ts";

const { Page } = await import("./sales-contacts.page.tsx");
const { salesContactsQuery } = await import("./sales-contacts.queries.ts");
const { Page: PrivacyPage } = await import("../privacy/privacy.page.tsx");
const { storeCustomersQuery } = await import("../privacy/privacy.queries.ts");
const { productStore } = await import("../infra/product.ts");

after(() => productStore.set("ven_1", null));
productStore.set("ven_1", null);

const request: SalesContact = {
  id: "slc_1",
  productId: "prod_1",
  name: "Ada Lovelace",
  email: "ada@globex.test",
  company: "Globex",
  message: "We need 20 seats and SSO.",
  planHint: "business",
  instance: null,
  status: "new",
  anonymizedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
};

const erased: SalesContact = {
  ...request,
  id: "slc_2",
  name: "",
  email: "",
  message: null,
  anonymizedAt: "2026-10-02T00:00:00Z",
};

const buyer: StoreCustomer = {
  id: "scu_1",
  email: "ada@globex.test",
  name: "Ada",
  createdAt: "2026-10-01T00:00:00Z",
  deletedAt: null,
};

const seedContacts = (role: Role) => (client: Parameters<typeof seedMe>[0]) => {
  seedMe(client, role);
  client.setQueryData(salesContactsQuery(null, "").queryKey, infinite([request, erased]));
};

test("the requests list the author, the message and the plan, and sales marks them as handled", () => {
  for (const role of ["owner", "admin", "sales"] as const) {
    const html = render(Page, { seed: seedContacts(role) });
    assert.match(html, /Ada Lovelace/, role);
    assert.match(html, /mailto:ada@globex\.test/, role);
    assert.match(html, /We need 20 seats and SSO\./, role);
    assert.match(html, />Mark as handled</, role);
    assert.match(html, /Erased at the author&#x27;s request|Erased at the author's request/, role);
  }
});

test("only owner and admin can erase and support only reads", () => {
  assert.match(render(Page, { seed: seedContacts("owner") }), />Erase data</);
  assert.match(render(Page, { seed: seedContacts("admin") }), />Erase data</);
  for (const role of ["sales", "support"] as const) {
    assert.doesNotMatch(render(Page, { seed: seedContacts(role) }), />Erase data</, role);
  }
  const support = render(Page, { seed: seedContacts("support") });
  assert.match(support, /Ada Lovelace/);
  assert.doesNotMatch(support, />Mark as handled</);
});

test("the privacy page lists buyer accounts and erases only for owner and admin", () => {
  const seedAs = (role: Role) => (client: Parameters<typeof seedMe>[0]) => {
    seedMe(client, role);
    client.setQueryData(
      storeCustomersQuery("").queryKey,
      infinite([buyer, { ...buyer, id: "scu_2", email: "gone@x.invalid", deletedAt: "2026-10-02T00:00:00Z" }]),
    );
  };
  const owner = render(PrivacyPage, { seed: seedAs("owner") });
  assert.match(owner, /ada@globex\.test/);
  assert.match(owner, />Erase data</);
  assert.doesNotMatch(owner, /gone@x\.invalid/);
  assert.doesNotMatch(render(PrivacyPage, { seed: seedAs("sales") }), />Erase data</);
});
