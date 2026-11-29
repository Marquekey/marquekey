import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT, LICENSE } from "../../infra/fixtures.ts";
import { render } from "../../infra/testing.tsx";
import type { PortalLicense } from "../../infra/types.ts";

const { Page } = await import("./airgap.page.tsx");
const { licensesQuery, meQuery } = await import("../../infra/queries.ts");

function seeded(licenses: PortalLicense[]) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(licensesQuery("acme").queryKey, {
      pages: [{ data: licenses, nextCursor: null }],
      pageParams: [""],
    });
  };
}

test("a manager uploads a batch for a license that can go without network", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seeded([{ ...LICENSE, canUploadOffline: true }]) });
  assert.match(html, /Drop the batch file/);
  assert.match(html, /Process batch/);
});

test("without an eligible license the page says so", () => {
  const html = render(Page, { params: { slug: "acme" }, seed: seeded([{ ...LICENSE, canUploadOffline: false }]) });
  assert.match(html, /Batches are not available here/);
});
