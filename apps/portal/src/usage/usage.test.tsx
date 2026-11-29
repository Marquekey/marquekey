import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT, DETAIL, USAGE, USAGE_PERIOD } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { PortalUsage } from "../infra/types.ts";

const { Page } = await import("./usage.page.tsx");
const { LicenseUsageLink } = await import("../licenses/license.usage.tsx");
const { licenseQuery, meQuery, usageQuery } = await import("../infra/queries.ts");

function seed(usage: PortalUsage) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(licenseQuery(DETAIL.id).queryKey, DETAIL);
    client.setQueryData(usageQuery(DETAIL.id).queryKey, usage);
  };
}

const params = { slug: "acme", licenseId: DETAIL.id };

test("the current period shows the chart, the numbers, the projected charge and the dispute button", () => {
  const html = render(Page, { seed: seed(USAGE), params });
  assert.match(html, /Servers/);
  assert.match(html, /role="img"[^>]*aria-label="Daily usage of Servers"/);
  assert.match(html, /Peak so far/);
  assert.match(html, /Charge if the period closed now/);
  assert.match(html, /\$10\.00/);
  assert.match(html, /Report a problem with this usage/);
  assert.match(html, /Previous periods/);
  assert.match(html, /See invoice/);
});

test("without the licensed preview the charge is hidden and the usage stays", () => {
  const usage: PortalUsage = {
    ...USAGE,
    canPreviewCharge: false,
    current: [{ ...USAGE_PERIOD, charge: null, canDispute: false }],
    previous: [],
  };
  const html = render(Page, { seed: seed(usage), params });
  assert.match(html, /Peak so far/);
  assert.doesNotMatch(html, /Charge if the period closed now/);
  assert.doesNotMatch(html, /Report a problem/);
});

test("an estimated period says so and a disputed one cannot be disputed again", () => {
  const usage: PortalUsage = {
    ...USAGE,
    current: [{ ...USAGE_PERIOD, estimated: true, isDisputed: true, canDispute: false }],
    previous: [],
  };
  const html = render(Page, { seed: seed(usage), params });
  assert.match(html, /Estimated/);
  assert.match(html, /You disputed this period/);
  assert.doesNotMatch(html, /Report a problem/);
});

test("an estimated period explains the offline policy and an override shows apart from the real peak", () => {
  const estimated: PortalUsage = {
    ...USAGE,
    current: [{ ...USAGE_PERIOD, estimated: true, observedMax: 12, billedValue: 8 }],
    previous: [],
  };
  const carried = render(Page, { seed: seed(estimated), params });
  assert.match(carried, /an estimate from the last measured one/);
  assert.match(carried, /Peak so far/);
  assert.match(carried, /Counted for billing/);
  const skipped = render(Page, { seed: seed({ ...estimated, offlinePolicy: "skip" }), params });
  assert.match(skipped, /no usage is counted for it yet/);
  assert.doesNotMatch(skipped, /an estimate from the last measured one/);
  const plain = render(Page, { seed: seed(USAGE), params });
  assert.doesNotMatch(plain, /Counted for billing/);
});

test("a previous period with an override shows the value counted for billing next to the peak", () => {
  const usage: PortalUsage = {
    ...USAGE,
    current: [],
    previous: [{ ...USAGE_PERIOD, id: "upd_past", observedMax: 12, billedValue: 8, overageUnits: 1 }],
  };
  const html = render(Page, { seed: seed(usage), params });
  assert.match(html, /Peak 12/);
  assert.match(html, /Counted for billing: 8/);
  const plain = render(Page, {
    seed: seed({ ...USAGE, current: [], previous: [{ ...USAGE_PERIOD, id: "upd_past" }] }),
    params,
  });
  assert.doesNotMatch(plain, /Counted for billing/);
});

test("a period closed without a charge says so and a disputed one keeps its mark", () => {
  const usage: PortalUsage = {
    ...USAGE,
    current: [],
    previous: [
      { ...USAGE_PERIOD, id: "upd_skipped", status: "skipped", charge: null, overageUnits: 3 },
      { ...USAGE_PERIOD, id: "upd_exported", status: "exported", charge: null, isDisputed: true },
    ],
  };
  const html = render(Page, { seed: seed(usage), params });
  assert.match(html, /Not charged/);
  assert.match(html, /Disputed/);
  assert.doesNotMatch(html, /\$10\.00/);
});

test("the headings keep their order with current and previous periods", () => {
  const html = render(Page, { seed: seed(USAGE), params });
  const levels = [...html.matchAll(/<h([1-3])/g)].map((match) => match[1]);
  assert.deepEqual(levels, ["1", "2", "3", "2"]);
});

test("a license without measured usage shows an empty state", () => {
  const html = render(Page, { seed: seed({ ...USAGE, current: [], previous: [] }), params });
  assert.match(html, /No usage to show/);
});

test("the license page links to the usage only when there is something to show", () => {
  const withUsage = render(() => <LicenseUsageLink license={DETAIL} />, { seed: seed(USAGE) });
  assert.match(withUsage, /See usage/);
  assert.match(withUsage, /href="\/acme\/licenses\/lic_1\/usage"/);
  const hidden = render(() => <LicenseUsageLink license={DETAIL} />, {
    seed: seed({ ...USAGE, isShown: false }),
  });
  assert.equal(hidden, "");
});

test("the usage page prefetches only the license and its usage", async () => {
  const { prefetchUsagePage } = await import("../infra/queries.ts");
  const asked: unknown[] = [];
  const client = { prefetchQuery: async (options: { queryKey: unknown }) => asked.push(options.queryKey) };
  await prefetchUsagePage(client as never, "lic_1");
  assert.deepEqual(
    asked.map((key) => (key as unknown[])[0]),
    ["license", "usage"],
  );
});
