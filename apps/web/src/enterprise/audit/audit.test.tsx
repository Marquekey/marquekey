import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render } from "../../infra/testing.tsx";

const RUNNER = "bun:test";
const { mock } = (await import(RUNNER)) as {
  mock: { module(name: string, factory: () => Record<string, unknown>): void };
};
const { SearchInput, useDebouncedValue } = await import("@marquekey/ui/search-input.tsx");
const debounced: unknown[] = [];
mock.module("@marquekey/ui/search-input.tsx", () => ({
  SearchInput,
  useDebouncedValue: <T,>(value: T, delayMs?: number) => {
    debounced.push(value);
    return useDebouncedValue(value, delayMs);
  },
}));

const { Page } = await import("./audit.page.tsx");
const { auditExportsQuery, auditSettingsQuery } = await import("./audit.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");

function seed(status: "enabled" | "locked") {
  return (client: QueryClient) => {
    client.setQueryData(capabilitiesQuery.queryKey, {
      items: [
        { capability: "audit.advanced", status, tier: "enterprise", scope: "vendor", limitKey: null, limit: null },
      ],
      upgradeUrl: "https://example.test/upgrade",
      state: "valid",
    });
    client.setQueryData(
      auditExportsQuery.queryKey,
      infinite([
        {
          id: "aex_1",
          format: "csv",
          status: "ready",
          filters: {},
          sha256: "ab",
          expiresAt: "2030-01-01T00:00:00Z",
          requestedBy: "u",
          createdAt: "2026-11-01T00:00:00Z",
        },
      ]),
    );
    client.setQueryData(auditSettingsQuery.queryKey, {
      retentionDays: 90,
      effectiveRetentionDays: 90,
      hashChainEnabled: true,
      communityRetentionDays: 30,
      maxRetentionDays: 400,
      chainDays: 3,
      chainLastDay: "2026-11-01",
    } as never);
  };
}

test("locked, the audit keeps the exports already generated and their download, without search or new exports", () => {
  const html = render(Page, { seed: seed("locked") });
  assert.match(html, /is an Enterprise feature/);
  assert.match(html, /Exports/);
  assert.match(html, /Download/);
  assert.doesNotMatch(html, /Request an export/);
  assert.doesNotMatch(html, />Search</);
});

test("the audit search waits for the filters to settle before it asks the API", () => {
  debounced.length = 0;
  render(Page, { seed: seed("enabled") });
  assert.equal(debounced.length > 0, true);
  assert.match(JSON.stringify(debounced[0]), /"action":""/);
});
