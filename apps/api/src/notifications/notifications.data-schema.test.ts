import { expect, test } from "bun:test";
import { NOTICES } from "@marquekey/platform/notices";
import { noticeEntry } from "./notifications.catalog.ts";
import { SAMPLES } from "./test/notifications.lab.ts";

test("every notice has a sample and the sample passes its data schema", () => {
  expect(Object.keys(SAMPLES).sort()).toEqual(Object.keys(NOTICES).sort());
  for (const [type, sample] of Object.entries(SAMPLES)) {
    expect(noticeEntry(type)?.dataSchema.safeParse(sample.data).success).toBe(true);
  }
});

test("data of the wrong shape is refused, and unknown keys are dropped", () => {
  expect(noticeEntry("usage.limit_reached")?.dataSchema.safeParse({ limit: 3 }).success).toBe(false);
  expect(
    noticeEntry("activation.takeover")?.dataSchema.safeParse({ ...SAMPLES["activation.takeover"].data, windowHours: 0 })
      .success,
  ).toBe(false);
  expect(
    noticeEntry("certificate.expiring")?.dataSchema.safeParse({
      ...SAMPLES["certificate.expiring"].data,
      kind: "other",
    }).success,
  ).toBe(false);
});

test("a backup failure carries a reason code, never free text that could hold credentials", () => {
  const schema = noticeEntry("backup.failed")?.dataSchema;
  expect(schema?.safeParse({ destination: "Offsite", reason: "storage_full" }).success).toBe(true);
  expect(
    schema?.safeParse({ destination: "Offsite", reason: "https://user:secret@bucket.example.test/x?sig=abc" }).success,
  ).toBe(false);
  expect(schema?.safeParse({ destination: "x".repeat(101), reason: "timeout" }).success).toBe(false);
});
