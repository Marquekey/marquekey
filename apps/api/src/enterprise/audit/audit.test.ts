import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { auditChain, auditExportParts, auditExports, auditSettings } from "@marquekey/db/enterprise/audit";
import { events } from "@marquekey/db/events";
import { makeEvent } from "@marquekey/db/testing/events.factory";
import { createFixtureContext, type FixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeReseller } from "@marquekey/db/testing/resellers.factory";
import { addDays } from "@marquekey/platform/time";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { purgeExpiredEvents } from "../../events/events.service.ts";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { FIXED_NOW, type TestPrincipal, useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { runChain } from "./audit.chain.ts";
import { auditExportPartAad, runExports } from "./audit.exports.ts";
import { canonicalize } from "./audit.jcs.ts";

const random = seededRandom("audit-advanced");
const harness = useHarness("audit");

let counter = 0;
function tenant() {
  const vendorId = fixtureId(random, "ven_");
  const owner = (extra: Partial<TestPrincipal> = {}): TestPrincipal => ({
    vendorId,
    mode: "live",
    resellerId: null,
    ...extra,
  });
  return { vendorId, owner };
}

async function boot(vendorId: string) {
  const owner: TestPrincipal = { vendorId, mode: "live", resellerId: null };
  expect((await harness.request(owner, "GET", "/v1/audit/settings")).status).toBe(200);
  return createFixtureContext(harness.sql, {
    seed: `audit:${counter++}`,
    tenant: { vendorId, productId: "", mode: "live", resellerId: null },
  });
}

const ago = (days: number) => addDays(FIXED_NOW, -days);

async function emit(ctx: FixtureContext, at: Date, action = "license.created", extra: object = {}) {
  return makeEvent(ctx, { productId: null, mode: null, at, action, data: { fixture: true }, ...extra });
}

async function partsOf(exportId: string) {
  return harness.db
    .select()
    .from(auditExportParts)
    .where(eq(auditExportParts.auditExportId, exportId))
    .orderBy(asc(auditExportParts.seq));
}

async function eventCount(vendorId: string) {
  return (await harness.db.select({ id: events.id }).from(events).where(eq(events.vendorId, vendorId))).length;
}

async function withLockedLicense<T>(run: (locked: Deps, app: ReturnType<typeof harness.withRoutes>) => Promise<T>) {
  const issuer = await startMarquekeyIssuer(harness.clock.now);
  try {
    const locked: Deps = { ...harness.deps, marquekeyPublicKeys: [issuer.publicKey] };
    return await run(locked, harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, locked));
  } finally {
    await issuer.close();
  }
}

async function tamper(vendorId: string, id: string, data: Record<string, unknown>) {
  await harness.sql.begin(async (tx) => {
    await tx`set local marquekey.retention = 'on'`;
    const [row] = await tx`select * from events where vendor_id = ${vendorId} and id = ${id}`;
    await tx`delete from events where vendor_id = ${vendorId} and id = ${id}`;
    await tx`insert into events (id, vendor_id, product_id, mode, at, actor_type, actor_id, action, license_id, customer_id, reseller_id, request_id, data)
      values (${row?.id}, ${row?.vendor_id}, ${row?.product_id}, ${row?.mode}, ${row?.at}, ${row?.actor_type}, ${row?.actor_id}, ${row?.action}, ${row?.license_id}, ${row?.customer_id}, ${row?.reseller_id}, ${row?.request_id}, ${JSON.stringify(data)}::jsonb)`;
  });
}

test("lowering the retention or turning the chain off needs a recent proof of the owner, raising or keeping it does not", async () => {
  const { owner, vendorId } = tenant();
  await boot(vendorId);
  const stale = () => owner({ authenticatedAt: addDays(FIXED_NOW, -30) });
  const patch = (principal: ReturnType<typeof owner>, body: Record<string, unknown>) =>
    harness.request(principal, "PATCH", "/v1/audit/settings", body);
  expect((await patch(owner(), { retentionDays: 1000, hashChainEnabled: true })).status).toBe(200);
  expect((await patch(stale(), { retentionDays: 900 })).json).toMatchObject({ code: "reauth_required" });
  expect((await patch(stale(), { hashChainEnabled: false })).json).toMatchObject({ code: "reauth_required" });
  expect((await patch(stale(), { retentionDays: 1000, hashChainEnabled: true })).status).toBe(200);
  expect((await patch(stale(), { retentionDays: 1100 })).status).toBe(200);
  expect((await patch(owner(), { retentionDays: 900, hashChainEnabled: false })).json).toMatchObject({
    retentionDays: 900,
    hashChainEnabled: false,
  });
});

test("the canonical serialization sorts keys, drops spaces and keeps JSON numbers", () => {
  expect(canonicalize({ b: [1, 2.5, -0, 1e21], a: { z: null, y: "a\u0001" }, c: true })).toBe(
    '{"a":{"y":"a\\u0001","z":null},"b":[1,2.5,0,1e+21],"c":true}',
  );
});

test("the chain closes a day two days later, links every day and notices an event that changed", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  const first = await emit(ctx, new Date("2025-12-20T10:00:00.000Z"));
  await emit(ctx, new Date("2025-12-20T10:00:00.000Z"), "license.revoked");
  await emit(ctx, new Date("2025-12-22T23:59:59.999Z"), "license.updated", { data: { nested: { b: 1, a: [1, 2] } } });
  await emit(ctx, new Date("2025-12-31T12:00:00.000Z"));
  const set = await harness.request(owner(), "PATCH", "/v1/audit/settings", { hashChainEnabled: true });
  expect(set.status).toBe(200);
  expect(await runChain(harness.deps)).toBe(11);
  const rows = await harness.db
    .select()
    .from(auditChain)
    .where(eq(auditChain.vendorId, vendorId))
    .orderBy(asc(auditChain.day));
  expect(rows.map((row) => row.day)[0]).toBe("2025-12-20");
  expect(rows.at(-1)?.day).toBe("2025-12-30");
  expect(rows[0]).toMatchObject({ count: 2, prevHash: null });
  expect(rows[1]).toMatchObject({ count: 0, firstEventId: null, prevHash: rows[0]?.hash });
  expect(rows[2]).toMatchObject({ count: 1, prevHash: rows[1]?.hash });
  expect(await runChain(harness.deps)).toBe(0);
  const ok = await harness.request(owner(), "GET", "/v1/audit/chain/verify");
  expect(ok.json).toMatchObject({ ok: true, daysChecked: 11, brokenDay: null, reason: null });
  harness.clock.set(addDays(FIXED_NOW, 1));
  expect(await runChain(harness.deps)).toBe(1);
  harness.clock.set(FIXED_NOW);
  await tamper(vendorId, first.id, { fixture: "edited" });
  const broken = await harness.request(owner(), "GET", "/v1/audit/chain/verify?from=2025-12-21");
  expect(broken.json).toMatchObject({ ok: true });
  const all = await harness.request(owner(), "GET", "/v1/audit/chain/verify");
  expect(all.json).toMatchObject({ ok: false, brokenDay: "2025-12-20", reason: "hash" });
  const logged = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "audit.chain_broken")));
  expect(logged).toHaveLength(1);
  expect(logged[0]?.data).toMatchObject({ day: "2025-12-20", reason: "hash" });
  await harness.db
    .update(auditChain)
    .set({ count: 9 })
    .where(and(eq(auditChain.vendorId, vendorId), eq(auditChain.day, "2025-12-22")));
  const link = await harness.request(owner(), "GET", "/v1/audit/chain/verify?from=2025-12-21");
  expect(link.json).toMatchObject({ ok: false, brokenDay: "2025-12-22", reason: "count" });
});

test("a chain row removed from the middle breaks the link of the next day and the chain waits for the flag and the license", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  await emit(ctx, new Date("2025-12-25T10:00:00.000Z"));
  expect(await runChain(harness.deps)).toBe(0);
  await harness.request(owner(), "PATCH", "/v1/audit/settings", { hashChainEnabled: true });
  await withLockedLicense(async (locked) => {
    expect(await runChain(locked)).toBe(0);
  });
  expect(await runChain(harness.deps)).toBe(6);
  await harness.db.delete(auditChain).where(and(eq(auditChain.vendorId, vendorId), eq(auditChain.day, "2025-12-27")));
  const result = await harness.request(owner(), "GET", "/v1/audit/chain/verify");
  expect(result.json).toMatchObject({ ok: false, brokenDay: "2025-12-28", reason: "link" });
});

test("a check of the chain covers at most audit.chain.verifyMaxDays and follows the hourly limit of the instance", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  await emit(ctx, ago(120));
  await harness.request(owner(), "PATCH", "/v1/audit/settings", { hashChainEnabled: true });
  expect(await runChain(harness.deps)).toBe(119);
  const latest = await harness.request(owner(), "GET", "/v1/audit/chain/verify");
  expect(latest.status, latest.text).toBe(200);
  expect(latest.json).toMatchObject({ ok: true, from: "2025-10-04", to: "2025-12-30", daysChecked: 88 });
  const wide = await harness.request(owner(), "GET", "/v1/audit/chain/verify?from=2025-09-03&to=2025-12-30");
  expect(wide.status).toBe(400);
  expect(wide.json).toMatchObject({ code: "invalid_request" });
  const exact = await harness.request(owner(), "GET", "/v1/audit/chain/verify?from=2025-09-03&to=2025-12-01");
  expect(exact.json).toMatchObject({ ok: true, from: "2025-09-03", to: "2025-12-01", daysChecked: 90 });
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 9; attempt += 1) {
    statuses.push((await harness.request(owner(), "GET", "/v1/audit/chain/verify?from=2025-12-29")).status);
  }
  expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 429]);
  const other = tenant();
  await boot(other.vendorId);
  expect((await harness.request(other.owner(), "GET", "/v1/audit/chain/verify")).status).toBe(200);
  harness.clock.advance(3_600_000);
  expect((await harness.request(owner(), "GET", "/v1/audit/chain/verify?from=2025-12-29")).status).toBe(200);
});

test("the retention goes up to the vendor setting while licensed and never past the maximum", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  const young = await emit(ctx, ago(200));
  const mid = await emit(ctx, ago(500));
  await emit(ctx, ago(1200));
  await emit(ctx, ago(3000));
  const tooLong = await harness.request(owner(), "PATCH", "/v1/audit/settings", { retentionDays: 4000 });
  expect(tooLong.json).toMatchObject({ code: "invalid_request" });
  const set = await harness.request(owner(), "PATCH", "/v1/audit/settings", { retentionDays: 1000 });
  expect(set.json).toMatchObject({
    retentionDays: 1000,
    communityRetentionDays: 365,
    maxRetentionDays: 2555,
    effectiveRetentionDays: 1000,
  });
  await purgeExpiredEvents(harness.deps);
  const left = await harness.db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), ne(events.action, "settings.updated")));
  expect(left.map((row) => row.id).sort()).toEqual([young.id, mid.id].sort());
});

test("a vendor without the extended retention keeps the Community purge", async () => {
  const { vendorId } = tenant();
  const ctx = await boot(vendorId);
  const young = await emit(ctx, ago(200));
  await emit(ctx, ago(500));
  await purgeExpiredEvents(harness.deps);
  const left = await harness.db.select({ id: events.id }).from(events).where(eq(events.vendorId, vendorId));
  expect(left.map((row) => row.id)).toEqual([young.id]);
});

test("without the license the purge stops, the old events are hidden and they come back with the license", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  const young = await emit(ctx, ago(200));
  const mid = await emit(ctx, ago(500));
  const old = await emit(ctx, ago(1200));
  await harness.request(owner(), "PATCH", "/v1/audit/settings", { retentionDays: 1000 });
  await withLockedLicense(async (locked, app) => {
    const before = await eventCount(vendorId);
    await purgeExpiredEvents(locked);
    expect(await eventCount(vendorId)).toBe(before);
    const listed = await app.request(owner(), "GET", "/v1/events?limit=100");
    const ids = (listed.json as { data: { id: string }[] }).data.map((row) => row.id);
    expect(ids).toContain(young.id);
    expect(ids).not.toContain(mid.id);
    expect(ids).not.toContain(old.id);
    const settings = await app.request(owner(), "GET", "/v1/audit/settings");
    expect(settings.json).toMatchObject({ retentionDays: 1000, effectiveRetentionDays: null });
  });
  const licensed = await harness.request(owner(), "GET", "/v1/events?limit=100");
  expect((licensed.json as { data: { id: string }[] }).data.map((row) => row.id)).toContain(mid.id);
  await purgeExpiredEvents(harness.deps);
  const left = await harness.db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.vendorId, vendorId), ne(events.action, "settings.updated")));
  expect(left.map((row) => row.id).sort()).toEqual([young.id, mid.id].sort());
});

interface Listed {
  data: { id: string; action: string; resellerId: string | null }[];
  nextCursor: string | null;
}

test("the search filters by actor, action prefix, text and data, and pages by cursor", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  const a = await emit(ctx, ago(5), "license.created", { actorType: "user", actorId: "usr_a", data: { plan: "pro" } });
  const b = await emit(ctx, ago(4), "license.revoked", { actorType: "user", actorId: "usr_b", data: { plan: "pro" } });
  const c = await emit(ctx, ago(3), "customer.created", { data: { note: "100% legit_user" } });
  const d = await emit(ctx, ago(2), "customer.updated", { data: { plan: "team" } });
  const ids = async (query: string) =>
    ((await harness.request(owner(), "GET", `/v1/events/search?${query}`)).json as Listed).data.map((row) => row.id);
  expect(await ids("action=license.")).toEqual([b.id, a.id]);
  expect(await ids("action=license.*")).toEqual([b.id, a.id]);
  expect(await ids("action=customer.created")).toEqual([c.id]);
  expect(await ids("actorId=usr_b")).toEqual([b.id]);
  expect(await ids(`data=${encodeURIComponent('{"plan":"pro"}')}`)).toEqual([b.id, a.id]);
  expect(await ids(`q=${encodeURIComponent("100% legit_")}`)).toEqual([c.id]);
  expect(await ids(`q=${encodeURIComponent("TEAM")}`)).toEqual([d.id]);
  expect(
    await ids(`from=${encodeURIComponent(ago(4).toISOString())}&to=${encodeURIComponent(ago(3).toISOString())}`),
  ).toEqual([c.id, b.id]);
  const first = (await harness.request(owner(), "GET", "/v1/events/search?limit=3")).json as Listed;
  expect(first.data.map((row) => row.id)).toEqual([d.id, c.id, b.id]);
  const next = (await harness.request(owner(), "GET", `/v1/events/search?limit=3&cursor=${first.nextCursor}`))
    .json as Listed;
  expect(next.data.map((row) => row.id)).toContain(a.id);
  const bad = await harness.request(owner(), "GET", "/v1/events/search?data=nope");
  expect(bad.json).toMatchObject({ code: "invalid_request" });
});

test("the search shows the events of a reseller to the vendor only with full access", async () => {
  const { owner, vendorId } = tenant();
  const created = await harness.request(owner({ mode: "test" }), "POST", "/v1/products", {
    slug: `audit-${counter++}`,
    name: "Audit",
  });
  const productId = (created.json as { id: string }).id;
  const resellerId = fixtureId(random, "rsl_");
  const ctx = createFixtureContext(harness.sql, {
    seed: `audit:${counter++}`,
    tenant: { vendorId, productId, mode: "live", resellerId },
  });
  await makeReseller(ctx, { vendorAccess: "aggregate" });
  const own = await makeEvent(
    createFixtureContext(harness.sql, {
      seed: `audit:${counter++}`,
      tenant: { vendorId, productId, mode: "live", resellerId: null },
    }),
    { at: ago(2) },
  );
  const theirs = await makeEvent(ctx, { at: ago(1) });
  const ids = async (principal: TestPrincipal) =>
    ((await harness.request(principal, "GET", "/v1/events/search?action=license.")).json as Listed).data.map(
      (row) => row.id,
    );
  expect(await ids(owner())).toEqual([own.id]);
  const { resellers } = await import("@marquekey/db/resellers");
  await harness.db.update(resellers).set({ vendorAccess: "full" }).where(eq(resellers.id, resellerId));
  expect(await ids(owner())).toEqual([theirs.id, own.id]);
  const viaReseller = await harness.request(
    owner({ resellerId, resellerRole: "reseller_admin" }),
    "GET",
    "/v1/events/search?action=license.",
  );
  expect((viaReseller.json as Listed).data.map((row) => row.id)).toEqual([theirs.id]);
  const exportAsReseller = await harness.request(
    owner({ resellerId, resellerRole: "reseller_admin" }),
    "POST",
    "/v1/audit/exports",
    {
      format: "jsonl",
    },
  );
  expect(exportAsReseller.status).toBe(403);
});

test("an export is built by a job, sealed with the data key, and downloads with its sha256 and the chain hashes", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  const a = await emit(ctx, new Date("2025-12-20T10:00:00.000Z"), "license.created", {
    actorType: "user",
    actorId: "=cmd|x",
    data: { note: "plain" },
  });
  await emit(ctx, new Date("2025-12-21T10:00:00.000Z"), "customer.created");
  await harness.request(owner(), "PATCH", "/v1/audit/settings", { hashChainEnabled: true });
  await runChain(harness.deps);
  const stale = await harness.request(
    owner({ authenticatedAt: addDays(FIXED_NOW, -30) }),
    "POST",
    "/v1/audit/exports",
    {
      format: "jsonl",
    },
  );
  expect(stale.json).toMatchObject({ code: "reauth_required" });
  const created = await harness.request(owner(), "POST", "/v1/audit/exports", {
    format: "jsonl",
    filters: { action: "license." },
  });
  expect(created.status).toBe(201);
  const { id } = created.json as { id: string };
  expect(created.json).toMatchObject({ status: "pending", sha256: null });
  const early = await harness.request(owner(), "GET", `/v1/audit/exports/${id}/download`);
  expect(early.status).toBe(404);
  expect(await runExports(harness.deps)).toBe(1);
  const [row] = await harness.db.select().from(auditExports).where(eq(auditExports.id, id));
  expect(row?.status).toBe("ready");
  const sealed = await partsOf(id);
  expect(sealed.map((part) => [part.seq, part.isLast])).toEqual([
    [0, false],
    [1, true],
  ]);
  expect(sealed.every((part) => part.bytesEnc.startsWith("v2.") && !part.bytesEnc.includes(a.id))).toBe(true);
  const download = await harness.request(owner(), "GET", `/v1/audit/exports/${id}/download`);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-type")).toContain("ndjson");
  const sha = createHash("sha256").update(download.text, "utf8").digest("hex");
  expect(download.headers.get("x-content-sha256")).toBe(sha);
  expect(row?.fileSha256).toBe(sha);
  const lines = download.text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const eventLines = lines.filter((line) => line.kind !== "chain");
  expect(eventLines.map((line) => line.id)).toEqual([a.id]);
  const chain = lines.filter((line) => line.kind === "chain");
  const stored = await harness.db
    .select()
    .from(auditChain)
    .where(eq(auditChain.vendorId, vendorId))
    .orderBy(asc(auditChain.day));
  expect(chain.map((line) => line.hash)).toEqual(stored.map((link) => link.hash));
  const listed = await harness.request(owner(), "GET", "/v1/audit/exports");
  expect((listed.json as { data: { id: string; status: string }[] }).data[0]).toMatchObject({ id, status: "ready" });
  const logged = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "audit.exported")));
  expect(logged).toHaveLength(1);
  const csv = await harness.request(owner(), "POST", "/v1/audit/exports", {
    format: "csv",
    filters: { action: "license." },
  });
  await runExports(harness.deps);
  const csvFile = await harness.request(
    owner(),
    "GET",
    `/v1/audit/exports/${(csv.json as { id: string }).id}/download`,
  );
  expect(csvFile.headers.get("content-type")).toContain("text/csv");
  const csvLines = csvFile.text.trim().split("\n");
  expect(csvLines[0]).toBe(
    "id,at,mode,productId,actorType,actorId,action,licenseId,customerId,resellerId,requestId,data",
  );
  expect(csvLines[1]).toContain(a.id);
  expect(csvLines[1]).toContain(",user,'=cmd|x,license.created,");
  expect(csvLines.at(-1)).toContain("audit.chain");
});

test("an export that has more events than the setting allows fails and one past its time expires and loses its bytes", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  await emit(ctx, ago(3));
  const { vendorSettings } = await import("@marquekey/db/settings");
  await harness.db.insert(vendorSettings).values({ vendorId, key: "audit.export.maxEvents", value: 1000 });
  await harness.sql`insert into events (id, vendor_id, at, actor_type, action, data)
    select 'evt_bulk_' || ${vendorId} || g, ${vendorId}, ${ago(2).toISOString()}::timestamptz + g * interval '1 millisecond', 'system', 'license.created', '{}'
    from generate_series(1, 1001) g`;
  const big = await harness.request(owner(), "POST", "/v1/audit/exports", { format: "jsonl" });
  await runExports(harness.deps);
  const [failed] = await harness.db
    .select()
    .from(auditExports)
    .where(eq(auditExports.id, (big.json as { id: string }).id));
  expect(failed).toMatchObject({ status: "failed", fileSha256: null });
  expect(await partsOf(failed?.id ?? "")).toEqual([]);
  const small = await harness.request(owner(), "POST", "/v1/audit/exports", {
    format: "jsonl",
    filters: { actorId: "none" },
  });
  const smallId = (small.json as { id: string }).id;
  await runExports(harness.deps);
  expect((await harness.request(owner(), "GET", `/v1/audit/exports/${smallId}/download`)).status).toBe(200);
  expect(await partsOf(smallId)).toHaveLength(1);
  harness.clock.set(addDays(FIXED_NOW, 4));
  expect((await harness.request(owner(), "GET", `/v1/audit/exports/${smallId}/download`)).status).toBe(404);
  await runExports(harness.deps);
  const [expired] = await harness.db.select().from(auditExports).where(eq(auditExports.id, smallId));
  expect(expired).toMatchObject({ status: "expired" });
  expect(await partsOf(smallId)).toEqual([]);
});

test("a large export is sealed one batch of events at a time and downloads as the same file", async () => {
  const { owner, vendorId } = tenant();
  await boot(vendorId);
  const padding = "x".repeat(2_000);
  await harness.sql`insert into events (id, vendor_id, at, actor_type, action, data)
    select 'evt_part_' || ${vendorId} || lpad(g::text, 5, '0'), ${vendorId}, ${ago(2).toISOString()}::timestamptz + g * interval '1 millisecond', 'system', 'license.created', jsonb_build_object('padding', ${padding}::text)
    from generate_series(1, 2500) g`;
  const created = await harness.request(owner(), "POST", "/v1/audit/exports", { format: "csv" });
  const id = (created.json as { id: string }).id;
  expect(await runExports(harness.deps)).toBe(1);
  const parts = await partsOf(id);
  expect(parts.map((part) => [part.seq, part.isLast])).toEqual([
    [0, false],
    [1, false],
    [2, false],
    [3, true],
  ]);
  const opened = await Promise.all(
    parts.map((part) => harness.deps.secrets.open(harness.db, { vendorId }, part.bytesEnc, auditExportPartAad(part))),
  );
  expect(opened.map((text) => text.split("\n").length - 1)).toEqual([1_001, 1_000, 501, 0]);
  const download = await harness.request(owner(), "GET", `/v1/audit/exports/${id}/download`);
  expect(download.status).toBe(200);
  expect(download.text).toBe(opened.join(""));
  const sha = createHash("sha256").update(download.text, "utf8").digest("hex");
  expect(download.headers.get("x-content-sha256")).toBe(sha);
  const rows = download.text.trim().split("\n");
  expect(rows).toHaveLength(2_502);
  expect(rows[1]).toContain(`evt_part_${vendorId}00001`);
  expect(rows.at(-2)).toContain(`evt_part_${vendorId}02500`);
  expect(rows.at(-1)).toContain("audit.exported");
});

test("an export with a data filter that is not a JSON object is refused, and one already stored fails once", async () => {
  const { owner, vendorId } = tenant();
  await boot(vendorId);
  const refused = await harness.request(owner(), "POST", "/v1/audit/exports", {
    format: "jsonl",
    filters: { data: "[1]" },
  });
  expect(refused.status).toBe(400);
  expect(refused.json).toMatchObject({ code: "invalid_request" });
  const id = fixtureId(random, "aex_");
  await harness.db.insert(auditExports).values({
    id,
    vendorId,
    filters: { scopeMode: "live", data: "[1]" },
    format: "jsonl",
    expiresAt: addDays(FIXED_NOW, 3),
    requestedBy: "usr_x",
  });
  expect(await runExports(harness.deps)).toBe(1);
  const [row] = await harness.db.select().from(auditExports).where(eq(auditExports.id, id));
  expect(row?.status).toBe("failed");
  expect(await partsOf(id)).toEqual([]);
  expect(await runExports(harness.deps)).toBe(0);
});

test("without the license the advanced routes answer 403, a pending export waits and the files already made stay downloadable", async () => {
  const { owner, vendorId } = tenant();
  const ctx = await boot(vendorId);
  await emit(ctx, ago(3));
  const made = await harness.request(owner(), "POST", "/v1/audit/exports", { format: "jsonl" });
  const madeId = (made.json as { id: string }).id;
  await runExports(harness.deps);
  await withLockedLicense(async (locked, app) => {
    for (const [method, path] of [
      ["GET", "/v1/events/search"],
      ["GET", "/v1/audit/chain/verify"],
    ] as const) {
      const response = await app.request(owner(), method, path);
      expect(response.status, path).toBe(403);
      expect(response.json).toMatchObject({ code: "feature_not_licensed", capability: "audit.advanced" });
    }
    for (const [method, path, body] of [
      ["POST", "/v1/audit/exports", { format: "jsonl" }],
      ["PATCH", "/v1/audit/settings", { hashChainEnabled: true }],
    ] as const) {
      const response = await app.request(owner(), method, path, body);
      expect(response.status, path).toBe(403);
    }
    expect((await app.request(owner(), "GET", "/v1/audit/settings")).status).toBe(200);
    expect((await app.request(owner(), "GET", "/v1/audit/exports")).status).toBe(200);
    expect((await app.request(owner(), "GET", `/v1/audit/exports/${madeId}/download`)).status).toBe(200);
    const pendingId = fixtureId(random, "aex_");
    await harness.db.insert(auditExports).values({
      id: pendingId,
      vendorId,
      filters: { scopeMode: "live" },
      format: "jsonl",
      expiresAt: addDays(FIXED_NOW, 3),
      requestedBy: "usr_x",
    });
    expect(await runExports(locked)).toBe(0);
    const [waiting] = await harness.db.select().from(auditExports).where(eq(auditExports.id, pendingId));
    expect(waiting?.status).toBe("pending");
  });
  expect(await runExports(harness.deps)).toBe(1);
  expect(
    (
      await harness.db
        .select({ status: auditExports.status })
        .from(auditExports)
        .where(inArray(auditExports.vendorId, [vendorId]))
    ).map((row) => row.status),
  ).toEqual(expect.arrayContaining(["ready"]));
});

test("only owners and admins reach the audit routes", async () => {
  const { owner, vendorId } = tenant();
  await boot(vendorId);
  for (const role of ["developer", "sales", "support", "viewer"] as const) {
    expect((await harness.request(owner({ role }), "GET", "/v1/audit/settings")).status, role).toBe(403);
    expect((await harness.request(owner({ role }), "GET", "/v1/audit/exports")).status, role).toBe(403);
  }
  expect((await harness.request(owner({ role: "admin" }), "GET", "/v1/audit/settings")).status).toBe(200);
  expect((await harness.request(owner({ role: "viewer" }), "GET", "/v1/events/search")).status).toBe(200);
  const settings = (await harness.db.select().from(auditSettings)).filter((row) => row.vendorId === vendorId);
  expect(settings).toHaveLength(0);
});

test("an API key never reads or changes the audit settings and a change leaves settings.updated with the actor and both values", async () => {
  const { owner, vendorId } = tenant();
  await boot(vendorId);
  const key = owner({ credential: "api_key", scopes: ["audit:export"] });
  expect((await harness.request(key, "GET", "/v1/audit/settings")).status).toBe(403);
  const denied = await harness.request(key, "PATCH", "/v1/audit/settings", {
    retentionDays: 90,
    hashChainEnabled: false,
  });
  expect(denied.status).toBe(403);
  expect(await harness.db.select().from(auditSettings).where(eq(auditSettings.vendorId, vendorId))).toHaveLength(0);
  const changed = await harness.request(owner(), "PATCH", "/v1/audit/settings", { hashChainEnabled: true });
  expect(changed.status).toBe(200);
  const logged = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "settings.updated")));
  expect(logged).toHaveLength(1);
  expect(logged[0]).toMatchObject({ actorType: "user" });
  expect(logged[0]?.data).toMatchObject({
    area: "audit",
    keys: ["hashChainEnabled"],
    from: { hashChainEnabled: false },
    to: { hashChainEnabled: true },
  });
});
