import assert from "node:assert/strict";
import { test } from "node:test";
import type { Customer } from "../customers/customers.queries.ts";
import type { License } from "../licenses/licenses.queries.ts";
import { render, seedMe } from "./testing.tsx";

const { SearchSelect } = await import("./search-select.tsx");
const { activeLicensesQuery } = await import("../licenses/licenses.queries.ts");
const { activeCustomersQuery } = await import("../customers/customers.queries.ts");

test("the license selector lists the licenses of the second page", () => {
  const html = render(
    () => (
      <SearchSelect
        id="license"
        query={activeLicensesQuery}
        value=""
        onChange={() => undefined}
        optionLabel={(license) => license.keyPrefix ?? license.id}
        placeholder="Choose a license"
        searchLabel="Search licenses"
      />
    ),
    {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(activeLicensesQuery("").queryKey, {
          pages: [
            { data: [{ id: "lic_1", keyPrefix: "mk_first" } as License], nextCursor: "c1" },
            { data: [{ id: "lic_2", keyPrefix: "mk_second" } as License], nextCursor: null },
          ],
          pageParams: [null, "c1"],
        });
      },
    },
  );
  assert.match(html, /mk_first/);
  assert.match(html, /mk_second/);
  assert.match(html, /aria-label="Search licenses"/);
  assert.doesNotMatch(html, /Load more/);
});

test("the selector offers more pages and keeps a chosen customer that is not in the list", () => {
  const html = render(
    () => (
      <SearchSelect
        id="customer"
        query={activeCustomersQuery}
        value="cus_9"
        selectedLabel="Initech"
        onChange={() => undefined}
        optionLabel={(customer) => customer.name}
        placeholder="Choose a customer"
        searchLabel="Search customers"
      />
    ),
    {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(activeCustomersQuery("").queryKey, {
          pages: [{ data: [{ id: "cus_1", name: "Globex" } as Customer], nextCursor: "c1" }],
          pageParams: [null],
        });
      },
    },
  );
  assert.match(html, /Globex/);
  assert.match(html, /Initech/);
  assert.match(html, /Load more/);
});
