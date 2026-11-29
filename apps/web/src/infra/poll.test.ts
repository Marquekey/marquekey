import assert from "node:assert/strict";
import { test } from "node:test";
import { pollUntil } from "./poll.ts";

const interval = pollUntil<{ status: string }>((data) => data.status === "done", 1500);

test("the poll keeps going while the job runs and stops at the final state", () => {
  assert.equal(interval({ state: { status: "success", data: { status: "running" } } }), 1500);
  assert.equal(interval({ state: { status: "pending", data: undefined } }), 1500);
  assert.equal(interval({ state: { status: "success", data: { status: "done" } } }), false);
});

test("the poll stops at the first error even when the last data says running", () => {
  assert.equal(interval({ state: { status: "error", data: { status: "running" } } }), false);
});

const { pollWhileAny, pollUnlessError } = await import("./poll.ts");
const { auditExportsPoll } = await import("../enterprise/audit/audit.queries.ts");
const { reportRunsPoll } = await import("../enterprise/reports/reports.queries.ts");

const list = (status: "pending" | "error" | "success", ...states: string[]) =>
  ({
    state: { status, data: { pages: [{ data: states.map((state) => ({ status: state })) }] } },
  }) as never;

test("a list polls only while something in it is pending, and never after an error", () => {
  assert.equal(auditExportsPoll(list("success", "ready", "pending")), 5000);
  assert.equal(auditExportsPoll(list("success", "ready", "failed", "expired")), false);
  assert.equal(auditExportsPoll(list("error", "pending")), false);
  assert.equal(reportRunsPoll(list("success", "ready", "running")), 5000);
  assert.equal(reportRunsPoll(list("success", "ready", "failed")), false);
  assert.equal(reportRunsPoll({ state: { status: "pending", data: undefined } }), false);
  assert.equal(
    pollWhileAny<{ status: string }>(() => true, 10)({ state: { status: "pending", data: undefined } }),
    false,
  );
});

test("the HA poll keeps going until the first error", () => {
  const poll = pollUnlessError(15_000);
  assert.equal(poll({ state: { status: "success" } }), 15_000);
  assert.equal(poll({ state: { status: "error" } }), false);
});
