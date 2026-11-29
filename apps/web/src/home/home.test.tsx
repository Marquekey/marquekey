import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./home.page.tsx");
const queries = await import("./home.queries.ts");
const { productListQuery } = await import("../products/products.queries.ts");

test("the day buckets cover the last days in order and count events", () => {
  const now = new Date("2026-10-10T12:00:00Z");
  const days = queries.perDay(
    [
      { at: "2026-10-10T01:00:00Z" },
      { at: "2026-10-10T05:00:00Z" },
      { at: "2026-10-08T05:00:00Z" },
      { at: "2026-09-01T00:00:00Z" },
    ],
    3,
    now,
  );
  assert.deepEqual(days, [
    { day: "2026-10-08", count: 1 },
    { day: "2026-10-09", count: 0 },
    { day: "2026-10-10", count: 2 },
  ]);
});

test("without products the home invites to create the first one", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(productListQuery(false).queryKey, infinite([]));
    },
  });
  assert.match(html, /Start with your first product/);
});

test("with products the home shows the counts and the go live list in test mode", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        productListQuery(false).queryKey,
        infinite([
          {
            id: "prod_1",
            slug: "acme",
            name: "Acme",
            defaultLocale: "en",
            srcUrl: null,
            hostnameReporting: false,
            labelsReporting: false,
            customerNameInDocument: false,
            saleMode: "hybrid",
            modes: [{ mode: "live", trustMode: "simple", hasRoot: false, wentLiveAt: null }],
            archivedAt: null,
            createdAt: "2026-10-01T00:00:00Z",
            updatedAt: "2026-10-01T00:00:00Z",
          },
        ]),
      );
      client.setQueryData(queries.activeLicensesQuery(null).queryKey, { count: 100, hasMore: true });
      client.setQueryData(queries.expiringLicensesQuery(null).queryKey, { count: 4, hasMore: false });
      client.setQueryData(queries.revenueSummaryQuery(null).queryKey, {
        estimate: true,
        totals: [{ currency: "usd", licenses: 2, arr: 134_400, mrr: 11_200 }],
        failedPayments: 3,
        renewalsThisMonth: 5,
      });
      client.setQueryData(queries.trialsSummaryQuery(null).queryKey, {
        totals: { active: 6, started: 4, converted: 1, conversionRate: 0.25 },
      });
    },
  });
  assert.match(html, /100\+/);
  assert.match(html, /Ending in 30 days/);
  assert.match(html, /Test only/);
  assert.match(html, /Estimated MRR/);
  assert.match(html, /\$112/);
  assert.match(html, /Active trials/);
  assert.match(html, /25% of this month/);
  assert.match(html, /Failed payments/);
});

test("each count opens the license list already filtered", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        productListQuery(false).queryKey,
        infinite([
          {
            id: "prod_1",
            slug: "acme",
            name: "Acme",
            defaultLocale: "en",
            srcUrl: null,
            hostnameReporting: false,
            labelsReporting: false,
            customerNameInDocument: false,
            saleMode: "hybrid",
            modes: [{ mode: "live", trustMode: "simple", hasRoot: false, wentLiveAt: null }],
            archivedAt: null,
            createdAt: "2026-10-01T00:00:00Z",
            updatedAt: "2026-10-01T00:00:00Z",
          },
        ]),
      );
    },
  });
  assert.match(html, /href="\/licenses\?status=active"/);
  assert.match(html, /href="\/licenses\?status=active&amp;expiringWithinDays=30"/);
  assert.match(html, /href="\/licenses\?overLimit=true"/);
});
