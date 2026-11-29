import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";
import type { UsageReport } from "./usage-report.queries.ts";

const { UsageReportBody, monthChoices } = await import("./usage-report.page.tsx");
const { usageReportQuery } = await import("./usage-report.queries.ts");

const report: UsageReport = {
  from: "2026-08-01T00:00:00Z",
  window: 6,
  maxMonths: 24,
  months: [{ month: "2026-10", currency: "usd", overageUnits: 5, charge: 2500, invoicedCharge: 0 }],
  topLicenses: [
    {
      licenseId: "lic_1",
      customerName: "Globex",
      productId: "prod_1",
      meterKey: "seats",
      currency: "usd",
      overageUnits: 5,
      charge: 2500,
    },
  ],
  anomalies: [
    {
      periodId: "upd_1",
      licenseId: "lic_1",
      customerName: "Globex",
      meterKey: "seats",
      kind: "counter_stale",
      at: "2026-10-05T00:00:00Z",
      detail: { ref: "act_1" },
    },
  ],
};

test("the report shows the excess by month, the top licenses, the open anomalies and the export", () => {
  const html = render(() => <UsageReportBody productId="prod_1" />, {
    seed: (client) => client.setQueryData(usageReportQuery("test", "prod_1", null).queryKey, report),
  });
  assert.match(html, /2026-10/);
  assert.match(html, /\$25\.00/);
  assert.match(html, /Globex/);
  assert.match(html, /Stopped sending the counter/);
  assert.match(html, /Download/);
});

test("the window offers only the months the server allows and starts on the window it answered", () => {
  assert.deepEqual(monthChoices(24), [3, 6, 12, 24]);
  assert.deepEqual(monthChoices(10), [3, 6, 10]);
  assert.deepEqual(monthChoices(2), [2]);
  const html = render(() => <UsageReportBody productId="prod_1" />, {
    seed: (client) =>
      client.setQueryData(usageReportQuery("test", "prod_1", null).queryKey, { ...report, window: 4, maxMonths: 4 }),
  });
  assert.match(html, /<option value="4" selected="">4 months<\/option>/);
  assert.doesNotMatch(html, /24 months/);
});

test("an empty report invites to wait for the first excess", () => {
  const html = render(() => <UsageReportBody productId={null} />, {
    seed: (client) =>
      client.setQueryData(usageReportQuery("test", null, null).queryKey, {
        ...report,
        months: [],
        topLicenses: [],
        anomalies: [],
      }),
  });
  assert.match(html, /No excess in this window/);
  assert.match(html, /No open anomalies/);
});

test("the anomaly links go through the router and use the shared labels", () => {
  const html = render(() => <UsageReportBody productId="prod_1" />, {
    seed: (client) =>
      client.setQueryData(usageReportQuery("test", "prod_1", null).queryKey, {
        ...report,
        anomalies: [{ ...report.anomalies[0], kind: "invoice_payment_failed" }],
      } as UsageReport),
  });
  assert.match(html, /href="\/licenses\/lic_1"/);
  assert.match(html, /Usage invoice not paid/);
});

test("the export includes the chosen last day and releases the file after the download starts", async () => {
  const { downloadUsageExport } = await import("./usage-report.queries.ts");
  const requested: string[] = [];
  const revoked: string[] = [];
  const timers: (() => void)[] = [];
  const original = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, document: globalThis.document };
  const originalUrl = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  Object.assign(globalThis, {
    fetch: async (path: string) => {
      requested.push(path);
      return new Response("a,b");
    },
    setTimeout: (callback: () => void) => timers.push(callback),
    document: { createElement: () => ({ click: () => undefined }) },
  });
  URL.createObjectURL = () => "blob:usage";
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  try {
    await downloadUsageExport("prod_1", "csv", "2026-10-01", "2026-10-31");
    assert.deepEqual(revoked, []);
    timers[0]?.();
  } finally {
    Object.assign(globalThis, original);
    URL.createObjectURL = originalUrl.create;
    URL.revokeObjectURL = originalUrl.revoke;
  }
  const query = new URL(requested[0] ?? "", "http://x").searchParams;
  assert.equal(query.get("from"), "2026-10-01T00:00:00.000Z");
  assert.equal(query.get("to"), "2026-11-01T00:00:00.000Z");
  assert.deepEqual(revoked, ["blob:usage"]);
  assert.equal(globalThis.document, original.document);
  assert.equal(URL.revokeObjectURL, originalUrl.revoke);
});
