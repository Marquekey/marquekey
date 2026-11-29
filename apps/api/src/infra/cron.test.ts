import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { cronScheduleError, isCronDue, nextCronRun, previousCronRuns, runsPerHour, timezoneError } from "./cron.ts";

const fixtures: {
  schedules: { schedule: string; valid: boolean }[];
  timezones: { timezone: string; valid: boolean }[];
  matches: { schedule: string; timezone: string; at: string; due: boolean }[];
} = JSON.parse(await readFile(new URL("./testdata/cron.json", import.meta.url), "utf8"));

test("every schedule of the shared fixtures is accepted or refused as the agent will read it", () => {
  assert.deepEqual(
    fixtures.schedules.filter(({ schedule, valid }) => (cronScheduleError(schedule) === null) !== valid),
    [],
  );
});

test("every time zone of the shared fixtures is accepted or refused as the agent will read it", () => {
  assert.deepEqual(
    fixtures.timezones.filter(({ timezone, valid }) => (timezoneError(timezone) === null) !== valid),
    [],
  );
});

test("a refused schedule says which field is wrong", () => {
  assert.equal(cronScheduleError("0 25 * * *")?.values.field, "hour");
  assert.equal(cronScheduleError("0 0 * * 8")?.values.field, "day of the week");
  assert.match(cronScheduleError("0 0 *")?.message.message ?? "", /five fields/);
});

test("every minute of the shared fixtures is due or not as the scheduler of the agent decides, across daylight saving changes", () => {
  assert.deepEqual(
    fixtures.matches.filter(({ schedule, timezone, at, due }) => isCronDue(schedule, timezone, new Date(at)) !== due),
    [],
  );
});

test("the next run of a schedule is the first due minute after the given time, in its time zone", () => {
  assert.equal(
    nextCronRun("0 3 * * *", "UTC", new Date("2026-10-07T03:00:00Z"))?.toISOString(),
    "2026-10-08T03:00:00.000Z",
  );
  assert.equal(
    nextCronRun("0 3 * * *", "UTC", new Date("2026-10-07T02:59:30Z"))?.toISOString(),
    "2026-10-07T03:00:00.000Z",
  );
  assert.equal(
    nextCronRun("30 9 * * 1", "America/Santo_Domingo", new Date("2026-10-07T00:00:00Z"))?.toISOString(),
    "2026-10-12T13:30:00.000Z",
  );
  assert.equal(
    nextCronRun("0 0 1 1 *", "UTC", new Date("2026-10-07T00:00:00Z"))?.toISOString(),
    "2027-01-01T00:00:00.000Z",
  );
  assert.equal(nextCronRun("0 0 31 2 *", "UTC", new Date("2026-10-07T00:00:00Z")), null);
});

test("the previous runs of a schedule go back from the given time, newest first", () => {
  assert.deepEqual(
    previousCronRuns("0 3 * * *", "UTC", new Date("2026-10-07T03:00:00Z"), 3).map((run) => run.toISOString()),
    ["2026-10-06T03:00:00.000Z", "2026-10-05T03:00:00.000Z", "2026-10-04T03:00:00.000Z"],
  );
  assert.deepEqual(
    previousCronRuns("15 */6 * * *", "UTC", new Date("2026-10-07T12:15:01Z"), 2).map((run) => run.toISOString()),
    ["2026-10-07T12:15:00.000Z", "2026-10-07T06:15:00.000Z"],
  );
});

test("a schedule runs once an hour at most when its minute field has a single value", () => {
  assert.equal(runsPerHour("0 * * * *"), 1);
  assert.equal(runsPerHour("0,30 * * * *"), 2);
  assert.equal(runsPerHour("*/15 3 * * *"), 4);
  assert.equal(runsPerHour("* * * * *"), 60);
});
