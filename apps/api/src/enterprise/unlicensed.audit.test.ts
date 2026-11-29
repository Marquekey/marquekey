import { afterEach, expect, test } from "bun:test";
import { auditChain, auditExports } from "@marquekey/db/enterprise/audit";
import { events } from "@marquekey/db/events";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { addDays } from "@marquekey/platform/time";
import { asc, count, eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { purgeExpiredEvents } from "../events/events.service.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../infra/testing.ts";
import { runChain } from "./audit/audit.chain.ts";
import { runExports } from "./audit/audit.exports.ts";
import { endCustomer, expectNotLicensed, unlicensedLab } from "./test/unlicensed.test-lab.ts";

const harness = useHarness("unlicensed_audit");
const lab = unlicensedLab(harness);
const fixtures = activationFixtures(harness);
const random = seededRandom("unlicensed-audit");
let counter = 0;

afterEach(lab.reset);

const ago = (days: number) => addDays(FIXED_NOW, -days);

async function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const owner: TestPrincipal = { vendorId, mode: "live", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/audit/settings")).status).toBe(200);
  const ctx = createFixtureContext(harness.sql, {
    seed: `unl-audit:${counter++}`,
    tenant: { vendorId, productId: "", mode: "live", resellerId: null },
  });
  return { vendorId, owner, ctx };
}

const emit = (ctx: FixtureContext, at: Date, action = "license.created") =>
  makeEvent(ctx, { productId: null, mode: null, at, action, data: { fixture: true } });

const eventCount = async (vendorId: string) =>
  (await harness.db.select({ n: count() }).from(events).where(eq(events.vendorId, vendorId)))[0]?.n ?? 0;

test("events older than the Community retention are not deleted and stay hidden without audit.advanced, and come back with the license", async () => {
  const { owner, vendorId, ctx } = await tenant();
  const young = await emit(ctx, ago(200));
  const mid = await emit(ctx, ago(500));
  const old = await emit(ctx, ago(1200));
  await harness.request(owner, "PATCH", "/v1/audit/settings", { retentionDays: 1000 });
  const locked = await lab.lock();
  const before = await eventCount(vendorId);
  await purgeExpiredEvents(locked.deps);
  expect(await eventCount(vendorId)).toBe(before);
  const listed = await locked.app.request(owner, "GET", "/v1/events?limit=100");
  const ids = (listed.json as { data: { id: string }[] }).data.map((row) => row.id);
  expect(ids).toContain(young.id);
  expect(ids).not.toContain(mid.id);
  expect(ids).not.toContain(old.id);
  const licensed = await harness.request(owner, "GET", "/v1/events?limit=100");
  expect((licensed.json as { data: { id: string }[] }).data.map((row) => row.id)).toContain(mid.id);
});

test("the advanced search is closed without audit.advanced", async () => {
  const { owner, vendorId, ctx } = await tenant();
  await emit(ctx, ago(3));
  const locked = await lab.lock();
  const before = await eventCount(vendorId);
  expectNotLicensed(await locked.app.request(owner, "GET", "/v1/events/search"), "audit.advanced");
  expect(await eventCount(vendorId)).toBe(before);
});

test("new exports are closed without audit.advanced and a pending one waits", async () => {
  const { owner, vendorId, ctx } = await tenant();
  await emit(ctx, ago(3));
  const locked = await lab.lock();
  const exportRows = async () =>
    (await harness.db.select({ n: count() }).from(auditExports).where(eq(auditExports.vendorId, vendorId)))[0]?.n ?? 0;
  const before = await exportRows();
  expectNotLicensed(
    await locked.app.request(owner, "POST", "/v1/audit/exports", { format: "jsonl" }),
    "audit.advanced",
  );
  expect(await exportRows()).toBe(before);
  const pendingId = fixtureId(random, "aex_");
  await harness.db.insert(auditExports).values({
    id: pendingId,
    vendorId,
    filters: { scopeMode: "live" },
    format: "jsonl",
    expiresAt: addDays(FIXED_NOW, 3),
    requestedBy: "usr_x",
  });
  expect(await runExports(locked.deps)).toBe(0);
  const [waiting] = await harness.db.select().from(auditExports).where(eq(auditExports.id, pendingId));
  expect(waiting?.status).toBe("pending");
  expect(await runExports(harness.deps)).toBe(1);
});

test("the chain is closed and its job does not run without audit.advanced, and it completes the pending days after the license returns", async () => {
  const { owner, vendorId, ctx } = await tenant();
  await emit(ctx, new Date("2025-12-20T10:00:00.000Z"));
  await emit(ctx, new Date("2025-12-22T23:59:59.999Z"), "license.updated");
  expect((await harness.request(owner, "PATCH", "/v1/audit/settings", { hashChainEnabled: true })).status).toBe(200);
  const locked = await lab.lock();
  expectNotLicensed(await locked.app.request(owner, "GET", "/v1/audit/chain/verify"), "audit.advanced");
  expectNotLicensed(await locked.app.request(owner, "PATCH", "/v1/audit/settings", { hashChainEnabled: false }));
  const chainRows = async () =>
    harness.db.select().from(auditChain).where(eq(auditChain.vendorId, vendorId)).orderBy(asc(auditChain.day));
  expect(await runChain(locked.deps)).toBe(0);
  expect(await chainRows()).toHaveLength(0);
  expect(await runChain(harness.deps)).toBeGreaterThan(0);
  const rows = await chainRows();
  expect(rows[0]).toMatchObject({ day: "2025-12-20", prevHash: null });
  expect(rows.slice(1).every((row, index) => row.prevHash === rows[index]?.hash)).toBe(true);
});

test("exports already generated stay listed, ready and downloadable without audit.advanced", async () => {
  const { owner, ctx } = await tenant();
  await emit(ctx, ago(3));
  const made = await harness.request(owner, "POST", "/v1/audit/exports", { format: "jsonl" });
  const madeId = (made.json as { id: string }).id;
  await runExports(harness.deps);
  const locked = await lab.lock();
  expect((await locked.app.request(owner, "GET", "/v1/audit/exports")).status).toBe(200);
  expect((await locked.app.request(owner, "GET", "/v1/audit/settings")).status).toBe(200);
  const download = await locked.app.request(owner, "GET", `/v1/audit/exports/${madeId}/download`);
  expect(download.status, download.text.slice(0, 100)).toBe(200);
  const [row] = await harness.db.select().from(auditExports).where(eq(auditExports.id, madeId));
  expect(row?.status).toBe("ready");
});

test("an end customer instance keeps refreshing without audit.advanced", async () => {
  const setup = await fixtures.licensed();
  const customer = endCustomer(harness, setup);
  await customer.activate();
  const locked = await lab.lock();
  await customer.refresh(locked.app.request);
});
