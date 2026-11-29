import { expect, test } from "bun:test";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { addDays } from "@marquekey/platform/time";
import { sql } from "drizzle-orm";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { tasks } from "./events.tasks.ts";

const random = seededRandom("events");
const harness = useHarness("events");

interface EventBody {
  id: string;
  action: string;
  mode: string | null;
  productId: string | null;
  data: Record<string, unknown>;
}

interface Listed {
  data: EventBody[];
  nextCursor: string | null;
}

let counter = 0;
function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "test",
    resellerId: null,
    ...extra,
  });
  return { vendorId, owner };
}

async function newProduct(owner: TestPrincipal) {
  const created = await harness.request(owner, "POST", "/v1/products", { slug: `ev-${counter++}`, name: "Events" });
  return (created.json as { id: string }).id;
}

const contextOf = (vendorId: string, productId: string, mode: "test" | "live" = "test") =>
  createFixtureContext(harness.sql, { seed: `events:${counter++}`, tenant: { vendorId, productId, mode } });

async function list(principal: TestPrincipal, query = "") {
  const response = await harness.request(principal, "GET", `/v1/events${query}`);
  expect(response.status).toBe(200);
  return response.json as Listed;
}

test("events are listed newest first for the mode of the credential, with every filter", async () => {
  const { vendorId, owner } = tenant();
  const productA = await newProduct(owner());
  const productB = await newProduct(owner());
  const license = fixtureId(random, "lic_");
  const a = contextOf(vendorId, productA);
  const b = contextOf(vendorId, productB);
  const first = await makeEvent(a, {
    action: "license.created",
    at: addDays(FIXED_NOW, -3),
    actorType: "api_key",
    actorId: "key_1",
  });
  const second = await makeEvent(a, { action: "license.revoked", at: addDays(FIXED_NOW, -2), licenseId: null });
  const third = await makeEvent(b, { action: "license.updated", at: addDays(FIXED_NOW, -1) });
  await makeEvent(contextOf(vendorId, productA, "live"), { action: "license.created" });
  expect((await list(owner(), "?action=license.*")).data.map((event) => event.id)).toEqual([
    third.id,
    second.id,
    first.id,
  ]);
  expect((await list(owner(), `?productId=${productA}&action=license.*`)).data.map((event) => event.id)).toEqual([
    second.id,
    first.id,
  ]);
  expect((await list(owner(), "?action=license.created")).data.map((event) => event.id)).toEqual([first.id]);
  expect((await list(owner(), "?action=license.revoked")).data.map((event) => event.id)).toEqual([second.id]);
  expect((await list(owner(), "?actorId=key_1")).data.map((event) => event.id)).toEqual([first.id]);
  const from = addDays(FIXED_NOW, -2.5).toISOString();
  const to = addDays(FIXED_NOW, -1.5).toISOString();
  expect((await list(owner(), `?action=license.*&from=${from}&to=${to}`)).data.map((event) => event.id)).toEqual([
    second.id,
  ]);
  expect(license).toBeDefined();
  const live = await list(owner({ mode: "live" }), "?action=license.*");
  expect(live.data.map((event) => event.mode)).toEqual(["live"]);
});

test("a page ends with a cursor that continues without repeats", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const ctx = contextOf(vendorId, productId);
  const made = [];
  for (let index = 0; index < 5; index += 1) {
    made.push(await makeEvent(ctx, { action: "license.updated", at: addDays(FIXED_NOW, -index) }));
  }
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let round = 0; round < 5; round += 1) {
    const page: Listed = await list(owner(), `?action=license.updated&limit=2${cursor ? `&cursor=${cursor}` : ""}`);
    seen.push(...page.data.map((event) => event.id));
    cursor = page.nextCursor;
    if (!cursor) {
      break;
    }
  }
  expect(seen).toEqual(made.map((event) => event.id));
  expect((await harness.request(owner(), "GET", "/v1/events?cursor=garbage")).status).toBe(400);
});

test("vendor-level events show in live and never in test, and one vendor never sees another's events", async () => {
  const { vendorId, owner } = tenant();
  const { vendorId: other, owner: stranger } = tenant();
  const productId = await newProduct(owner());
  const strangerProduct = await newProduct(stranger());
  const config = await makeEvent(contextOf(vendorId, productId), {
    productId: null,
    mode: null,
    action: "product.updated",
  });
  const foreign = await makeEvent(contextOf(other, strangerProduct), { action: "license.created" });
  expect((await list(owner())).data.map((event) => event.id)).not.toContain(config.id);
  expect((await list(owner({ mode: "live" }))).data.map((event) => event.id)).toContain(config.id);
  for (const principal of [owner(), owner({ mode: "live" })]) {
    expect((await list(principal)).data.map((event) => event.id)).not.toContain(foreign.id);
  }
  expect((await list(stranger())).data.map((event) => event.id)).toContain(foreign.id);
  expect((await harness.request(owner(), "GET", `/v1/events?productId=${strangerProduct}`)).json).toMatchObject({
    data: [],
  });
});

test("partitions.ensure creates the coming months of events and moves their rows out of the default", async () => {
  const { vendorId, owner } = tenant();
  const productId = await newProduct(owner());
  const now = harness.clock.now();
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 3));
  const early = await makeEvent(contextOf(vendorId, productId), { action: "license.created", at: nextMonth });
  await tasks(harness.deps)["partitions.ensure"].run();
  const months = [0, 1, 2].map((step) => {
    const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + step, 1));
    return `events_${at.getUTCFullYear()}${String(at.getUTCMonth() + 1).padStart(2, "0")}`;
  });
  const names = (
    await harness.db.execute<{ name: string }>(
      sql`select c.relname::text as name from pg_inherits i join pg_class c on c.oid = i.inhrelid
        where i.inhparent = 'events'::regclass`,
    )
  ).map((row) => row.name);
  expect(names).toEqual(expect.arrayContaining([...months, "events_default"]));
  const [home] = await harness.db.execute<{ partition: string }>(
    sql`select tableoid::regclass::text as partition from events where id = ${early.id}`,
  );
  expect(home?.partition).toBe(months[1]);
});
