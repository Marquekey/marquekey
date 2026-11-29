import { type ApiMessage, defineMessage } from "@marquekey/i18n";

export interface CronProblem {
  message: ApiMessage;
  values: Record<string, string>;
}

const CRON_FIVE_FIELDS = defineMessage(
  "use five fields separated by single spaces: minute, hour, day of the month, month, day of the week",
);
const CRON_INVALID_ITEM = defineMessage('{field}: "{item}" is not valid');
const TIMEZONE_NOT_IANA = defineMessage("{timezone} is not an IANA time zone");

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of the month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of the week", min: 0, max: 7 },
] as const;

const ITEM = /^(?:(\*)|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/;

export function cronScheduleError(schedule: string): CronProblem | null {
  const parts = schedule.split(" ");
  if (parts.length !== 5 || parts.some((part) => part === "")) {
    return { message: CRON_FIVE_FIELDS, values: {} };
  }
  for (const [index, field] of FIELDS.entries()) {
    for (const item of (parts[index] ?? "").split(",")) {
      const match = ITEM.exec(item);
      const [, star, from, to, step] = match ?? [];
      const low = star ? field.min : Number(from);
      const high = star ? field.max : Number(to ?? from);
      const hasValidStep = step === undefined || (Number(step) >= 1 && Number(step) <= field.max);
      const stepFitsItem = star !== undefined || step === undefined || to !== undefined;
      const isValid =
        match !== null && stepFitsItem && hasValidStep && low >= field.min && high <= field.max && low <= high;
      if (!isValid) {
        return { message: CRON_INVALID_ITEM, values: { field: field.name, item } };
      }
    }
  }
  return null;
}

export function timezoneError(timezone: string): CronProblem | null {
  if (timezone === "UTC" || Intl.supportedValuesOf("timeZone").includes(timezone)) {
    return null;
  }
  return { message: TIMEZONE_NOT_IANA, values: { timezone } };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const formatters = new Map<string, Intl.DateTimeFormat>();

function localParts(timezone: string, at: Date) {
  const formatter =
    formatters.get(timezone) ??
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    });
  formatters.set(timezone, formatter);
  return Object.fromEntries(formatter.formatToParts(at).map((part) => [part.type, part.value]));
}

function fieldMatches(schedule: string, index: number, values: readonly number[]) {
  const field = FIELDS[index];
  if (!field) {
    return false;
  }
  return (schedule.split(" ")[index] ?? "").split(",").some((item) => {
    const [, star, from, to, step] = ITEM.exec(item) ?? [];
    const low = star ? field.min : Number(from);
    const high = star ? field.max : Number(to ?? from);
    return values.some((value) => value >= low && value <= high && (value - low) % Number(step ?? 1) === 0);
  });
}

function matchesHour(schedule: string, local: Record<string, string>) {
  const parts = schedule.split(" ");
  const weekday = WEEKDAYS.indexOf(local.weekday ?? "");
  const day = fieldMatches(schedule, 2, [Number(local.day)]);
  const sameWeekday = fieldMatches(schedule, 4, [weekday, weekday + 7]);
  const isDayRestricted = !(parts[2] ?? "").startsWith("*");
  const isWeekdayRestricted = !(parts[4] ?? "").startsWith("*");
  const days = isDayRestricted && isWeekdayRestricted ? day || sameWeekday : day && sameWeekday;
  return days && fieldMatches(schedule, 1, [Number(local.hour)]) && fieldMatches(schedule, 3, [Number(local.month)]);
}

export function isCronDue(schedule: string, timezone: string, at: Date): boolean {
  const local = localParts(timezone, at);
  return matchesHour(schedule, local) && fieldMatches(schedule, 0, [Number(local.minute)]);
}

export function runsPerHour(schedule: string): number {
  return Array.from({ length: 60 }, (_, minute) => minute).filter((minute) => fieldMatches(schedule, 0, [minute]))
    .length;
}

const MINUTE_MS = 60_000;
const SEARCH_LIMIT_MS = 400 * 24 * 60 * MINUTE_MS;

function stepToRun(schedule: string, timezone: string, start: Date, direction: 1 | -1): Date | null {
  let at = start.getTime();
  const limit = at + direction * SEARCH_LIMIT_MS;
  while (direction === 1 ? at <= limit : at >= limit) {
    const local = localParts(timezone, new Date(at));
    if (!matchesHour(schedule, local)) {
      const minute = Number(local.minute);
      at += direction === 1 ? (60 - minute) * MINUTE_MS : -(minute + 1) * MINUTE_MS;
      continue;
    }
    if (fieldMatches(schedule, 0, [Number(local.minute)])) {
      return new Date(at);
    }
    at += direction * MINUTE_MS;
  }
  return null;
}

export function nextCronRun(schedule: string, timezone: string, after: Date): Date | null {
  const start = Math.floor(after.getTime() / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  return stepToRun(schedule, timezone, new Date(start), 1);
}

export function previousCronRuns(schedule: string, timezone: string, before: Date, count: number): Date[] {
  const runs: Date[] = [];
  let cursor = new Date(Math.ceil(before.getTime() / MINUTE_MS) * MINUTE_MS - MINUTE_MS);
  while (runs.length < count) {
    const run = stepToRun(schedule, timezone, cursor, -1);
    if (!run) {
      return runs;
    }
    runs.push(run);
    cursor = new Date(run.getTime() - MINUTE_MS);
  }
  return runs;
}
