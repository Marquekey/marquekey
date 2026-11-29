import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { storeSettings } from "@marquekey/db/store-settings";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { trialRequests, trials } from "@marquekey/db/trials";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { createApp } from "../app.ts";
import { AUTHZ_MATRIX } from "../infra/authz.registry.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { useHarness } from "../infra/testing.ts";
import {
  keptTrialRequest,
  newBuyer,
  newInstance,
  openTrialShop,
  postTrialRequest,
  RETURN_URL,
  startTrial,
  type TrialShop,
  trialRequest,
} from "./testing/trials.fixtures.ts";
import { pruneTrialRequests } from "./trials.retention.ts";

const harness = useHarness("trials_requests");
const random = seededRandom("trials_requests");
const URL_LIMIT = 2_083;

function lookup(shop: Pick<TrialShop, "host" | "slug">, id: string, ip = "198.51.100.30") {
  return harness.request(
    null,
    "POST",
    `http://${shop.host}/v1/store/${shop.slug}/trial-requests/lookup`,
    { id },
    { ip },
  );
}

async function rowsOf(shop: Pick<TrialShop, "vendorId">) {
  return harness.db.select().from(trialRequests).where(eq(trialRequests.vendorId, shop.vendorId));
}

async function setTrials(shop: TrialShop, trialsEnabled: boolean) {
  await harness.db
    .update(storeSettings)
    .set({ trialsEnabled })
    .where(and(eq(storeSettings.productId, shop.productId), eq(storeSettings.mode, "test")));
}

const codeOf = (response: { json: unknown }) => (response.json as { code?: string }).code;

test("the instance keeps its request and gets a short store URL with the id in the fragment; the base keeps only its hash", async () => {
  const shop = await openTrialShop(harness, random);
  const kept = await keptTrialRequest(harness, shop, await newInstance(), { email: "ada@example.test" });
  expect(kept.url.length).toBeLessThan(URL_LIMIT);
  expect(kept.url).toBe(`http://${shop.host}/test/${shop.slug}/trial#id=${kept.id}`);
  expect(kept.id).toMatch(/^trq_[A-Za-z0-9_-]{22}$/);
  const [row, ...others] = await rowsOf(shop);
  expect(others).toEqual([]);
  expect(row?.idHash).toBe(createHash("sha256").update(kept.id).digest("hex"));
  expect(row?.request).toBe(kept.token);
  expect(JSON.stringify(row)).not.toContain(kept.id);
  expect(row?.expiresAt.getTime()).toBe(harness.clock.now().getTime() + 30 * SECONDS.minute * 1000);
});

test("the store reads a request as often as it wants, starts the trial once and the request is gone after", async () => {
  const shop = await openTrialShop(harness, random);
  const instance = await newInstance();
  const kept = await keptTrialRequest(harness, shop, instance);
  const shown = { returnHost: new URL(RETURN_URL).host, hasEmail: false };
  for (let n = 0; n < 2; n++) {
    const read = await lookup(shop, kept.id);
    expect([read.status, read.json]).toEqual([200, shown]);
  }
  const buyer = await newBuyer(harness, shop, random);
  const started = await startTrial(harness, shop, buyer, { requestId: kept.id });
  expect(started.status).toBe(201);
  expect(started.json).toMatchObject({ returnUrl: RETURN_URL });
  const trialId = (started.json as { trialId: string }).trialId;
  const [trial] = await harness.db.select().from(trials).where(eq(trials.id, trialId));
  expect(trial).toMatchObject({ source: "instance", instanceJkt: instance.jkt });
  expect(await rowsOf(shop)).toEqual([]);
  const after = await lookup(shop, kept.id);
  expect([after.status, codeOf(after)]).toEqual([404, "trial_request_not_found"]);
  const twice = await Promise.all([
    startTrial(harness, shop, buyer, { requestId: kept.id }),
    startTrial(harness, shop, buyer, { requestId: kept.id }),
  ]);
  for (const again of twice) {
    expect([again.status, (again.json as { trialId: string }).trialId]).toEqual([200, trialId]);
  }
  expect(await harness.db.select().from(trials).where(eq(trials.vendorId, shop.vendorId))).toHaveLength(1);
});

test("a double click on start makes one trial", async () => {
  const shop = await openTrialShop(harness, random);
  const kept = await keptTrialRequest(harness, shop, await newInstance());
  const buyer = await newBuyer(harness, shop, random);
  const both = await Promise.all([
    startTrial(harness, shop, buyer, { requestId: kept.id }),
    startTrial(harness, shop, buyer, { requestId: kept.id }),
  ]);
  expect(both.map((response) => response.status).sort()).toEqual([200, 201]);
  const ids = new Set(both.map((response) => (response.json as { trialId: string }).trialId));
  expect(ids.size).toBe(1);
});

test("an expired request reads and starts as not found, and the trials job purges it", async () => {
  const shop = await openTrialShop(harness, random);
  const kept = await keptTrialRequest(harness, shop, await newInstance());
  const unknown = await lookup(shop, "trq_AAAAAAAAAAAAAAAAAAAAAA");
  expect([unknown.status, codeOf(unknown)]).toEqual([404, "trial_request_not_found"]);
  harness.clock.advance(30 * SECONDS.minute * 1000);
  const read = await lookup(shop, kept.id);
  expect([read.status, codeOf(read)]).toEqual([404, "trial_request_not_found"]);
  const buyer = await newBuyer(harness, shop, random);
  const started = await startTrial(harness, shop, buyer, { requestId: kept.id });
  expect([started.status, codeOf(started)]).toEqual([404, "trial_request_not_found"]);
  expect(await rowsOf(shop)).toHaveLength(1);
  expect(await pruneTrialRequests(harness.deps)).toBeGreaterThanOrEqual(1);
  expect(await rowsOf(shop)).toEqual([]);
});

test("a request lives trials.requestMaxAgeMinutes from its iat, not one more window from when it is kept", async () => {
  const shop = await openTrialShop(harness, random);
  const iat = numericDate(harness.clock.now()) - 20 * SECONDS.minute;
  const kept = await keptTrialRequest(harness, shop, await newInstance(), { iat });
  const [row] = await rowsOf(shop);
  expect(row?.expiresAt.getTime()).toBe((iat + 30 * SECONDS.minute) * 1000);
  harness.clock.advance(10 * SECONDS.minute * 1000 - 1000);
  expect((await lookup(shop, kept.id)).status).toBe(200);
  harness.clock.advance(1000);
  const read = await lookup(shop, kept.id);
  expect([read.status, codeOf(read)]).toEqual([404, "trial_request_not_found"]);
});

test("a request kept by one store is a neutral 404 from another, and the host must serve the product of the request", async () => {
  const shop = await openTrialShop(harness, random);
  const other = await openTrialShop(harness, random);
  const kept = await keptTrialRequest(harness, shop, await newInstance());
  const foreign = await lookup(other, kept.id);
  expect([foreign.status, codeOf(foreign)]).toEqual([404, "trial_request_not_found"]);
  const buyer = await newBuyer(harness, other, random);
  expect(codeOf(await startTrial(harness, other, buyer, { requestId: kept.id }))).toBe("trial_request_not_found");
  expect(await rowsOf(shop)).toHaveLength(1);

  const wrongHost = await trialRequest(harness, shop, await newInstance());
  const refused = await postTrialRequest(harness, other, { request: wrongHost.token, mode: "test" });
  expect([refused.status, codeOf(refused)]).toEqual([404, "not_found"]);
  const liveOnTestHost = await postTrialRequest(harness, shop, { request: wrongHost.token, mode: "live" });
  expect([liveOnTestHost.status, codeOf(liveOnTestHost)]).toEqual([404, "not_found"]);
  expect(await rowsOf(other)).toEqual([]);
  expect(await rowsOf(shop)).toHaveLength(1);
});

test("with trials off the request is not kept, a kept one reads as not found and starts as trials_disabled", async () => {
  const closed = await openTrialShop(harness, random, false);
  const token = (await trialRequest(harness, closed, await newInstance())).token;
  const refused = await postTrialRequest(harness, closed, { request: token, mode: "test" });
  expect([refused.status, codeOf(refused)]).toEqual([404, "trials_disabled"]);
  expect(await rowsOf(closed)).toEqual([]);

  const shop = await openTrialShop(harness, random);
  const kept = await keptTrialRequest(harness, shop, await newInstance());
  await setTrials(shop, false);
  const read = await lookup(shop, kept.id);
  expect([read.status, codeOf(read)]).toEqual([404, "trial_request_not_found"]);
  const buyer = await newBuyer(harness, shop, random);
  const started = await startTrial(harness, shop, buyer, { requestId: kept.id });
  expect([started.status, codeOf(started)]).toEqual([409, "trials_disabled"]);
  expect(await rowsOf(shop)).toHaveLength(1);
});

test("creating and reading requests have a cap per address", async () => {
  const shop = await openTrialShop(harness, random);
  const statuses: number[] = [];
  for (let n = 0; n < 21; n++) {
    statuses.push(
      (await postTrialRequest(harness, shop, { request: "not-a-jws", mode: "test" }, "198.51.100.77")).status,
    );
  }
  expect(statuses.slice(0, 20).every((status) => status === 400 || status === 422)).toBe(true);
  expect(statuses[20]).toBe(429);
  const reads: number[] = [];
  for (let n = 0; n < 21; n++) {
    reads.push((await lookup(shop, "trq_AAAAAAAAAAAAAAAAAAAAAA", "198.51.100.78")).status);
  }
  expect(reads.slice(0, 20).every((status) => status === 404)).toBe(true);
  expect(reads[20]).toBe(429);
});

test("the id never reaches the request log: lookup and start declare it secret and nothing logged carries it", async () => {
  const app = createApp(harness.deps, ROUTE_MODULES, AUTHZ_MATRIX);
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "t", version: "0" } }) as unknown as {
    paths: Record<string, Record<string, { "x-secrets"?: string[] }>>;
  };
  expect(doc.paths["/v1/store/{slug}/trial-requests/lookup"]?.post?.["x-secrets"]).toEqual(["id"]);
  expect(doc.paths["/v1/store/{slug}/trials"]?.post?.["x-secrets"]).toEqual(["requestId"]);

  const shop = await openTrialShop(harness, random);
  harness.requestLogs.length = 0;
  const kept = await keptTrialRequest(harness, shop, await newInstance());
  await lookup(shop, kept.id);
  const buyer = await newBuyer(harness, shop, random);
  expect((await startTrial(harness, shop, buyer, { requestId: kept.id })).status).toBe(201);
  const logged = JSON.stringify(harness.requestLogs);
  expect(logged).not.toContain(kept.id);
  expect(logged).not.toContain(kept.token);
});
