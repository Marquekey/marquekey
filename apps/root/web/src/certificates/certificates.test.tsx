import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./certificates.page.tsx");
const { certificatesQuery, clientsQuery } = await import("../infra/queries.ts");

const BASE = {
  rootKid: "rk_1",
  productId: "prod_1",
  mode: "live" as const,
  name: null,
  exp: "2027-01-01T00:00:00Z",
  createdAt: "2026-01-01T00:00:00Z",
};
const OWN = { ...BASE, id: "rcrt_own", clientId: null, sub: "iss_own", cap: ["license.issue", "artifact.sign"] };
const RESELLER = {
  ...BASE,
  id: "rcrt_res",
  clientId: "rcli_1",
  sub: "rsli_res",
  cap: ["license.issue", "report.sign"],
};
const CLIENTS = [
  { id: "rcli_1", slug: "one", name: "Partner One", brandVersion: 1, archivedAt: null, createdAt: BASE.createdAt },
  { id: "rcli_2", slug: "two", name: "Partner Two", brandVersion: 1, archivedAt: null, createdAt: BASE.createdAt },
];

function page() {
  return render(Page, {
    seed: (client) => {
      client.setQueryData(certificatesQuery.queryKey, [OWN, RESELLER]);
      client.setQueryData(clientsQuery.queryKey, CLIENTS);
    },
  });
}

test("the vendor's own issuer shows as text and only a reseller certificate offers to change its client", () => {
  const html = page();
  assert.doesNotMatch(html, /aria-label="Client of iss_own"/);
  assert.match(html, /aria-label="Client of rsli_res"/);
  assert.match(html, /Your own issuer/);
  assert.doesNotMatch(html, /<option[^>]*>Your own issuer<\/option>/);
});

test("the list says it shows the last certificates, not every one", () => {
  const html = page();
  assert.match(html, /The last 100 issuer certificates signed here/);
  assert.doesNotMatch(html, /Every issuer certificate/);
});
