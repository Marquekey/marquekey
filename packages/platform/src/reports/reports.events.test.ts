import { describe, expect, test } from "bun:test";
import { EVENTS } from "./reports.events.ts";

const run = {
  runId: "rpr_01",
  kind: "cohorts",
  productId: null,
  schedule: null,
  recipients: 0,
} as const;

describe("report events", () => {
  test("a report of an environment mode is a valid event", () => {
    for (const mode of ["test", "live", "e_staging"]) {
      expect(EVENTS["report.requested"].dataSchema.safeParse({ ...run, mode }).success).toBe(true);
      expect(EVENTS["report.downloaded"].dataSchema.safeParse({ ...run, mode, sha256: "" }).success).toBe(true);
    }
  });

  test("a mode outside live, test and the environments is refused", () => {
    expect(EVENTS["report.requested"].dataSchema.safeParse({ ...run, mode: "staging" }).success).toBe(false);
  });
});
