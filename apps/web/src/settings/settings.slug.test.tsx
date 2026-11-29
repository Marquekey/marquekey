import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { VendorSlugSection, addressOf, slugQuery } = await import("./settings.slug.tsx");

const editable = {
  slug: "acme",
  host: "acme.marquekey.test",
  previousSlug: null,
  aliasUntil: null,
  isEditable: true,
  editableUntil: "2026-12-01T00:00:00Z",
};

test("the confirmation names the new address on the same domain, or the bare slug without a host", () => {
  assert.equal(addressOf(editable, "acme-labs"), "acme-labs.marquekey.test");
  assert.equal(addressOf(editable, "acme"), "acme.marquekey.test");
  assert.equal(addressOf({ slug: "acme", host: null }, "acme-labs"), "acme-labs");
});

test("an editable slug shows the form with its button and keeps the confirmation closed until it is submitted", () => {
  const html = render(VendorSlugSection, {
    seed: (client) => client.setQueryData(slugQuery.queryKey, editable),
  });
  assert.match(html, /Change address/);
  assert.match(html, /You can change it once/);
  assert.doesNotMatch(html, /Change the address to/);
});

test("a slug that was already changed shows the address and the alias, with no form", () => {
  const html = render(VendorSlugSection, {
    seed: (client) =>
      client.setQueryData(slugQuery.queryKey, {
        ...editable,
        slug: "acme-labs",
        host: "acme-labs.marquekey.test",
        previousSlug: "acme",
        aliasUntil: "2027-06-01T00:00:00Z",
        isEditable: false,
        editableUntil: null,
      }),
  });
  assert.doesNotMatch(html, /Change address/);
  assert.match(html, /acme-labs\.marquekey\.test/);
  assert.match(html, /keeps serving your vendor/);
});
