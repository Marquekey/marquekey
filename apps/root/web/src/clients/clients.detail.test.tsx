import assert from "node:assert/strict";
import { test } from "node:test";
import { elementOf, render } from "../infra/testing.tsx";

const { Page } = await import("./clients.detail.page.tsx");
const { clientQuery } = await import("../infra/queries.ts");

const CLIENT = {
  id: "rcli_1",
  slug: "partner-one",
  name: "Partner One",
  brandVersion: 2,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  brand: { productName: "Partner Cloud" },
  assets: {},
  versions: [{ version: 2, assets: {}, createdAt: "2026-01-01T00:00:00Z" }],
  certificates: [] as { id: string; issuerKid: string; exp: string; createdAt: string }[],
};

function page(client: typeof CLIENT) {
  return render(Page, {
    params: { id: client.id },
    seed: (queryClient) => queryClient.setQueryData(clientQuery(client.id).queryKey, client),
  });
}

test("a client with certificates can't be deleted from its page, only archived", () => {
  const used = page({
    ...CLIENT,
    certificates: [{ id: "rcrt_1", issuerKid: "rsli_1", exp: "2027-01-01T00:00:00Z", createdAt: CLIENT.createdAt }],
  });
  assert.match(elementOf(used, "button", "Delete"), /disabled=""/);
  assert.match(used, /Archive it instead/);
  const unused = page(CLIENT);
  assert.doesNotMatch(elementOf(unused, "button", "Delete"), /disabled=""/);
  assert.doesNotMatch(unused, /Archive it instead/);
});

test("the slug of an existing client follows the same pattern as a new one", () => {
  assert.match(page(CLIENT), /pattern="\[a-z0-9\]\[a-z0-9\\-\]\{0,39\}"/);
});
