import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";
import type { CustomerDetail } from "./customers.queries.ts";

const { Page: CustomersPage } = await import("./customers.page.tsx");
const { Page: CustomerPage } = await import("./customers.detail.page.tsx");
const { customersQuery, customerQuery } = await import("./customers.queries.ts");
const { licensesQuery, NO_FILTERS } = await import("../licenses/licenses.queries.ts");

const CUSTOMER: CustomerDetail = {
  id: "cus_1",
  name: "Globex",
  resellerId: null,
  externalRef: "crm-9",
  notes: null,
  archivedAt: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  contacts: [
    {
      id: "con_1",
      customerId: "cus_1",
      email: "ops@globex.test",
      name: "Ops",
      locale: "en",
      portalRole: "manager",
      createdAt: "2026-10-01T00:00:00Z",
    },
  ],
};

test("the customer list links each customer to its page", () => {
  const html = render(CustomersPage, {
    seed: (client) => client.setQueryData(customersQuery("", false).queryKey, infinite([CUSTOMER])),
  });
  assert.match(html, /Globex/);
  assert.match(html, /crm-9/);
  assert.match(html, /href="\/customers\/cus_1"/);
});

test("the customer page shows contacts and an empty license table", () => {
  const html = render(CustomerPage, {
    params: { id: "cus_1" },
    seed: (client) => {
      seedMe(client);
      client.setQueryData(customerQuery("cus_1").queryKey, CUSTOMER);
      client.setQueryData(licensesQuery({ ...NO_FILTERS, customerId: "cus_1" }).queryKey, infinite([]));
    },
  });
  assert.match(html, /ops@globex\.test/);
  assert.match(html, /No licenses yet/);
  assert.match(html, /Add contact/);
});

test("removing a contact asks first and names the email", async () => {
  const { RemoveContactDialog } = await import("./customers.detail.page.tsx");
  const html = render(() => (
    <RemoveContactDialog
      contact={{ id: "con_1", email: "ana@globex.test", name: null, portalRole: "viewer" } as never}
      remove={{ error: null, isPending: false, mutate: () => {} }}
      onClose={() => {}}
    />
  ));
  assert.match(html, /Remove ana@globex\.test\?/);
  assert.match(html, /bg-destructive[^>]*>Remove contact/);
});
