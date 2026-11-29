import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { Page } = await import("./revoke.page.tsx");
const { rootKeysQuery } = await import("../infra/queries.ts");

test("signing the revocation list stays disabled until an issuer is marked", () => {
  const html = render(Page, {
    seed: (client) => client.setQueryData(rootKeysQuery.queryKey, []),
  });
  assert.match(html, /<button[^>]*disabled=""[^>]*type="submit"[^>]*>Sign the revocation list/);
});
