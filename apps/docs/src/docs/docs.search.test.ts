import assert from "node:assert/strict";
import { test } from "node:test";
import { type SearchEntry, searchPages, tokenize } from "./docs.search.ts";

const ENTRIES: SearchEntry[] = [
  { slug: "guides/add", title: "Add a product", description: "Create it in the dashboard.", headings: [], text: "" },
  {
    slug: "guides/trials",
    title: "Trials",
    description: "Start a trial.",
    headings: ["Products of a trial"],
    text: "",
  },
  {
    slug: "api/licenses",
    title: "Licenses: revoke",
    description: "POST /v1/licenses/{id}/revoke",
    headings: [],
    text: "",
    anchor: "post-v1-licenses-id-revoke",
    method: "POST",
  },
];

test("search ranks the title above the headings and needs every term", () => {
  assert.deepEqual(tokenize("Ádd a TXT-record"), ["ádd", "a", "txt", "record"]);
  assert.deepEqual(
    searchPages(ENTRIES, "product").map((result) => result.slug),
    ["guides/add", "guides/trials"],
  );
  assert.deepEqual(
    searchPages(ENTRIES, "product trial").map((result) => result.slug),
    ["guides/trials"],
  );
  assert.deepEqual(searchPages(ENTRIES, "   "), []);
});

test("search finds an endpoint by its path and keeps its anchor and method", () => {
  const [endpoint] = searchPages(ENTRIES, "v1 revoke");
  assert.deepEqual(endpoint && { slug: endpoint.slug, anchor: endpoint.anchor, method: endpoint.method }, {
    slug: "api/licenses",
    anchor: "post-v1-licenses-id-revoke",
    method: "POST",
  });
});
