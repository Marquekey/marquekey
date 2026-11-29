import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { PortalInvoice } from "../infra/types.ts";

const { Page } = await import("./invoices.page.tsx");
const { invoicesQuery, meQuery } = await import("../infra/queries.ts");

function seed(invoices: PortalInvoice[]) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(invoicesQuery.queryKey, { data: invoices });
  };
}

test("invoices show the number, the amount and only safe links", () => {
  const html = render(Page, {
    seed: seed([
      {
        id: "in_1",
        number: "INV-0001",
        status: "paid",
        amount: 14_700,
        currency: "usd",
        createdAt: "2026-11-01T00:00:00.000Z",
        hostedUrl: "https://invoice.stripe.test/in_1",
        pdfUrl: "javascript:alert(1)",
      },
    ]),
  });
  assert.match(html, /INV-0001/);
  assert.match(html, /\$147\.00/);
  assert.match(html, /View invoice/);
  assert.doesNotMatch(html, /javascript:/);
});

test("no invoices shows the empty state", () => {
  assert.match(render(Page, { seed: seed([]) }), /No invoices yet/);
});
