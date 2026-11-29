import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { problem, withFetch } from "./testing.tsx";

const { downloadAuditExport } = await import("../enterprise/audit/audit.queries.ts");
const { downloadRun, fetchRunTable } = await import("../enterprise/reports/reports.queries.ts");
const { downloadUsageExport } = await import("../usage-report/usage-report.queries.ts");

test("a refused download carries the problem of the API, not its status code", async () => {
  const attempts: (() => Promise<unknown>)[] = [
    () => downloadAuditExport({ id: "aex_1", format: "csv" } as never),
    () => downloadRun({ id: "rpr_1", kind: "cohorts" } as never),
    () => fetchRunTable("rpr_1"),
    () => downloadUsageExport(null, "csv", "", ""),
  ];
  for (const attempt of attempts) {
    const { result } = await withFetch([problem(403, "mode_mismatch")], attempt);
    assert.ok(result instanceof ApiError);
    assert.equal(result.code, "mode_mismatch");
  }
});

test("a download without network is a network error the panel can translate", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof fetch;
  try {
    const error = await downloadRun({ id: "rpr_1", kind: "cohorts" } as never).catch((caught: unknown) => caught);
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "network_error");
  } finally {
    globalThis.fetch = original;
  }
});
