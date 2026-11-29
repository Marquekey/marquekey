import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { FIXED_NOW, runConcurrently, useHarness } from "./testing.ts";

const RUNS = 8;

const harness = useHarness("harness");

beforeAll(async () => {
  await harness.db.execute(sql`create table counters (id text primary key, value integer not null)`);
});

beforeEach(async () => {
  await harness.db.execute(sql`truncate counters`);
  await harness.db.execute(sql`insert into counters (id, value) values ('c', 0)`);
});

async function counterValue() {
  const [row] = await harness.db.execute<{ value: number }>(sql`select value from counters where id = 'c'`);
  return row?.value;
}

async function increment(lock: boolean) {
  await harness.db.transaction(async (tx) => {
    const [row] = await tx.execute<{ value: number }>(
      lock ? sql`select value from counters where id = 'c' for update` : sql`select value from counters where id = 'c'`,
    );
    await tx.execute(sql`select pg_sleep(0.05)`);
    await tx.execute(sql`update counters set value = ${(row?.value ?? 0) + 1} where id = 'c'`);
  });
}

test("concurrent read-then-write transactions on real pool connections lose updates", async () => {
  const results = await runConcurrently(RUNS, () => increment(false));
  expect(results.every((result) => result.status === "fulfilled")).toBe(true);
  expect(await counterValue()).toBeLessThan(RUNS);
});

test("the same transactions with a row lock keep every update", async () => {
  const results = await runConcurrently(RUNS, () => increment(true));
  expect(results.every((result) => result.status === "fulfilled")).toBe(true);
  expect(await counterValue()).toBe(RUNS);
});

test("the clock of the dependencies starts fixed and only moves when the test moves it", async () => {
  expect(harness.deps.now()).toEqual(FIXED_NOW);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(harness.deps.now()).toEqual(FIXED_NOW);
  harness.clock.advance(90_000);
  expect(harness.deps.now()).toEqual(new Date(FIXED_NOW.getTime() + 90_000));
});

test("the harness puts the clock back before each test without the test asking", () => {
  expect(harness.deps.now()).toEqual(FIXED_NOW);
});
