import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render } from "../../infra/testing.tsx";

const { Page } = await import("./reports.page.tsx");
const { runsQuery, schedulesQuery } = await import("./reports.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");

const RUN = {
  id: "rpr_1",
  kind: "cohorts",
  months: 12,
  productId: null,
  groupBy: "none",
  mode: "live",
  scheduleId: null,
  schedule: null,
  recipients: [],
  status: "ready",
  sha256: "ab",
  expiresAt: "2030-01-01T00:00:00Z",
  createdAt: "2026-11-01T00:00:00Z",
};

function seed(status: "enabled" | "locked") {
  return (client: QueryClient) => {
    client.setQueryData(capabilitiesQuery.queryKey, {
      items: [
        { capability: "reports.advanced", status, tier: "enterprise", scope: "vendor", limitKey: null, limit: null },
      ],
      upgradeUrl: "https://example.test/upgrade",
      state: "valid",
    });
    client.setQueryData(runsQuery("cohorts").queryKey, infinite([RUN]) as never);
    client.setQueryData(
      schedulesQuery("cohorts").queryKey,
      infinite([{ ...RUN, id: "rpr_2", mode: "test", scheduleId: "rps_1", schedule: "0 9 * * 1" }]) as never,
    );
  };
}

test("locked, the reports keep their runs, CSV files and schedules without running new ones", () => {
  const html = render(Page, { seed: seed("locked") });
  assert.match(html, /is an Enterprise feature/);
  assert.match(html, /Report runs/);
  assert.match(html, /CSV/);
  assert.match(html, /Schedules/);
  assert.doesNotMatch(html, /Run report/);
});

test("each run and schedule says the mode of its data", () => {
  const html = render(Page, { seed: seed("enabled") });
  assert.match(html, /Run report/);
  assert.match(html, />Live</);
  assert.match(html, />Test</);
});
