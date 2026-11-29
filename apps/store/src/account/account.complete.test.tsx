import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render } from "../infra/testing.tsx";
import type { StoreAccount } from "../infra/types.ts";

const { Page } = await import("./account.complete.page.tsx");
const { meQuery } = await import("../infra/queries.ts");

const ACCOUNT: StoreAccount = {
  id: "scu_1",
  email: "ada@example.test",
  name: "",
  locale: "en",
  contacts: [],
  needsProfile: true,
};

function seed(account: StoreAccount | null) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, account);
  };
}

test("both fields cap their length at 200 characters", () => {
  const html = render(Page, { seed: seed(ACCOUNT) });
  assert.equal(html.match(/maxLength="200"/g)?.length, 2);
  assert.doesNotMatch(html, /aria-invalid="true"/);
});

test("without a session the page goes to the sign-in", () => {
  const html = render(Page, { seed: seed(null) });
  assert.match(html, /data-navigate="\/sign-in"/);
  assert.doesNotMatch(html, /Company name/);
});
