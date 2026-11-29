import assert from "node:assert/strict";
import { test } from "node:test";
import { batchFailures } from "@marquekey/ui/batch-output.ts";
import { infinite, render, seedMe } from "../../infra/testing.tsx";

const { Page } = await import("./airgap.page.tsx");
const { airgapBatchesQuery } = await import("./airgap.queries.ts");
const { productsQuery } = await import("../../infra/product.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");

const PRODUCT = { id: "prd_1", slug: "one", name: "One" };
const BATCH = {
  id: "agb_1",
  productId: "prd_1",
  requestCount: 1000,
  okCount: 997,
  errorCount: 3,
  createdAt: "2026-11-01T10:00:00Z",
};

function seeded(batches: (typeof BATCH)[], status: "enabled" | "locked") {
  return (client: Parameters<typeof seedMe>[0]) => {
    seedMe(client);
    const vendorId = "ven_1";
    client.setQueryData(productsQuery(vendorId).queryKey, [PRODUCT]);
    client.setQueryData(capabilitiesQuery.queryKey, {
      items: [
        {
          capability: "activations.airgapped",
          status,
          tier: "enterprise",
          scope: "vendor",
          limitKey: null,
          limit: null,
        },
      ],
      upgradeUrl: "https://example.test/upgrade",
      state: "valid",
    });
    client.setQueryData(airgapBatchesQuery("prd_1").queryKey, infinite(batches));
  };
}

test("the page offers the upload and lists the batches with their answers", () => {
  const html = render(Page, { seed: seeded([BATCH], "enabled") });
  assert.match(html, /Drop the .mkbatch file/);
  assert.match(html, /997/);
  assert.match(html, /Answer file/);
  assert.match(html, /aria-label="Air-gapped batches"/);
  assert.doesNotMatch(html, /does not include/);
});

test("locked, the page says what still works", () => {
  const html = render(Page, { seed: seeded([], "locked") });
  assert.match(html, /Batches still renew and deactivate/);
  assert.match(html, /No batches yet/);
});

test("the failures of an answer file are counted by code", () => {
  const output = [
    '{"requestHash":"a","ok":true,"bundle":"b"}',
    '{"requestHash":"b","ok":false,"code":"license_mismatch"}',
    '{"requestHash":"c","ok":false,"code":"invalid_request"}',
    '{"requestHash":"d","ok":false,"code":"invalid_request"}',
    "",
  ].join("\n");
  assert.deepEqual(batchFailures(output), [
    { code: "invalid_request", count: 2 },
    { code: "license_mismatch", count: 1 },
  ]);
});
