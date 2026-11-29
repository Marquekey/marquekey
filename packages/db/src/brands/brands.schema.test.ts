import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Sql } from "postgres";
import { singleConnection } from "../client.ts";
import { makeBrand, makeBrandAsset, makeBrandDomain } from "../testing/brands.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, type FixtureContext } from "../testing/fixtures.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makeProduct, makeProductHost } from "../testing/products.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("brands");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function tenant(): Promise<FixtureContext> {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

const HOSTS_UNIQUE = { code: "23505", constraint: "hosts_unique" };
const LOCK_POLLS = 100;

async function waitsOnHostLock(): Promise<boolean> {
  for (let poll = 0; poll < LOCK_POLLS; poll++) {
    const [row] = await sql<{ waiting: number }[]>`select count(*)::int as waiting from pg_locks
      where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`;
    if ((row?.waiting ?? 0) > 0) {
      return true;
    }
    await sql`select pg_sleep(0.02)`;
  }
  return false;
}
const VERIFIED_AT = new Date("2025-12-01T00:00:00Z");

const VERIFIED = { status: "verified" as const, verifiedAt: VERIFIED_AT };

test("a verified store domain cannot take a host that a product of any vendor serves, verified or as alias", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const brand = await makeBrand(ctx);
  const verified = await makeProductHost(other, { verifiedAt: VERIFIED_AT });
  const alias = await makeProductHost(other, { aliasUntil: VERIFIED_AT });
  assert.deepEqual(await pgFailure(makeBrandDomain(ctx, { brand, host: verified.host, ...VERIFIED })), HOSTS_UNIQUE);
  assert.deepEqual(await pgFailure(makeBrandDomain(ctx, { brand, host: alias.host, ...VERIFIED })), HOSTS_UNIQUE);
  const pending = await makeBrandDomain(ctx, { brand, host: verified.host });
  const verify = sql`update brand_domains set status = 'verified', verified_at = ${VERIFIED_AT.toISOString()}
    where id = ${pending.id}`;
  assert.deepEqual(await pgFailure(verify), HOSTS_UNIQUE);
});

test("a pending store domain blocks nobody, and a verified one keeps product hosts from being verified", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const brand = await makeBrand(ctx);
  const pending = await makeProductHost(other);
  await makeBrandDomain(ctx, { brand, host: pending.host });
  await sql`update product_hosts set verified_at = ${VERIFIED_AT.toISOString()} where id = ${pending.id}`;
  const held = await makeProductHost(other);
  await makeBrandDomain(ctx, { brand, host: held.host, purpose: "portal", ...VERIFIED });
  const verify = sql`update product_hosts set verified_at = ${VERIFIED_AT.toISOString()} where id = ${held.id}`;
  assert.deepEqual(await pgFailure(verify), HOSTS_UNIQUE);
  const alias = sql`update product_hosts set alias_until = ${VERIFIED_AT.toISOString()} where id = ${held.id}`;
  assert.deepEqual(await pgFailure(alias), HOSTS_UNIQUE);
});

test("two concurrent transactions cannot put the same host in both tables", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const brand = await makeBrand(ctx);
  const pending = await makeProductHost(other);
  let domainInserted: () => void = () => undefined;
  const inserted = new Promise<void>((resolve) => {
    domainInserted = resolve;
  });
  let releaseDomain: () => void = () => undefined;
  const release = new Promise<void>((resolve) => {
    releaseDomain = resolve;
  });
  const first = singleConnection(database.url);
  const second = singleConnection(database.url);
  const domain = first.begin(async (tx) => {
    await tx`insert into brand_domains (id, vendor_id, brand_id, host, purpose, source, verification_token, status, verified_at)
      values ('bdom_race', ${ctx.tenant.vendorId}, ${brand.id}, ${pending.host}, 'store', 'dns', 'race-token',
        'verified', ${VERIFIED_AT.toISOString()})`;
    domainInserted();
    await release;
  });
  await inserted;
  const verify = pgFailure(
    second.begin(
      (tx) => tx`update product_hosts set verified_at = ${VERIFIED_AT.toISOString()} where id = ${pending.id}`,
    ),
  );
  try {
    assert.equal(await waitsOnHostLock(), true);
  } finally {
    releaseDomain();
    await domain;
  }
  assert.deepEqual(await verify, HOSTS_UNIQUE);
  await Promise.all([first.end(), second.end()]);
});

test("a product host cannot be added verified on a store domain, nor a domain moved onto a served host", async () => {
  const ctx = await tenant();
  const brand = await makeBrand(ctx);
  const domain = await makeBrandDomain(ctx, { brand, ...VERIFIED });
  assert.deepEqual(await pgFailure(makeProductHost(ctx, { host: domain.host, verifiedAt: VERIFIED_AT })), HOSTS_UNIQUE);
  const served = await makeProductHost(ctx, { verifiedAt: VERIFIED_AT });
  const move = sql`update brand_domains set host = ${served.host} where id = ${domain.id}`;
  assert.deepEqual(await pgFailure(move), HOSTS_UNIQUE);
});

test("a host is unique among verified or failing brand domains and a brand has one domain per purpose", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const brand = await makeBrand(ctx);
  const otherBrand = await makeBrand(other);
  const domain = await makeBrandDomain(ctx, { brand });
  const contender = await makeBrandDomain(other, { brand: otherBrand, host: domain.host });
  await sql`update brand_domains set status = 'verified', verified_at = ${VERIFIED_AT.toISOString()}
    where id = ${contender.id}`;
  const held = { code: "23505", constraint: "brand_domains_held_host" };
  const verify = () => sql`update brand_domains set status = 'verified', verified_at = ${VERIFIED_AT.toISOString()}
    where id = ${domain.id}`;
  assert.deepEqual(await pgFailure(verify()), held);
  await sql`update brand_domains set status = 'failing', grace_until = ${VERIFIED_AT.toISOString()}
    where id = ${contender.id}`;
  assert.deepEqual(await pgFailure(verify()), held);
  await sql`update brand_domains set status = 'failed', verified_at = null, grace_until = null
    where id = ${contender.id}`;
  await verify();
  assert.deepEqual(await pgFailure(makeBrandDomain(ctx, { brand })), {
    code: "23505",
    constraint: "brand_domains_brand_purpose",
  });
  await makeBrandDomain(ctx, { brand, purpose: "portal" });
});

test("an installer domain is verified, a vendor has one default brand and an asset keeps its size", async () => {
  const ctx = await tenant();
  const brand = await makeBrand(ctx, { isDefault: true });
  assert.deepEqual(await pgFailure(makeBrandDomain(ctx, { brand, source: "installer" })), {
    code: "23514",
    constraint: "brand_domains_installer_verified",
  });
  await makeBrandDomain(ctx, { brand, source: "installer", verifiedAt: VERIFIED_AT, status: "verified" });
  assert.deepEqual(await pgFailure(makeBrand(ctx, { isDefault: true })), {
    code: "23505",
    constraint: "brands_one_default",
  });
  assert.deepEqual(await pgFailure(makeBrandAsset(ctx, { brand, size: 1 })), {
    code: "23514",
    constraint: "brand_assets_size",
  });
});

test("a brand domain cannot point to the brand of another vendor", async () => {
  const ctx = await tenant();
  const other = await tenant();
  const foreign = await makeBrand(other);
  assert.equal((await pgFailure(makeBrandDomain(ctx, { brand: foreign })))?.code, "23503");
});

test("a failing domain has its grace deadline and no other status has one", async () => {
  const ctx = await tenant();
  const brand = await makeBrand(ctx);
  const grace = { code: "23514", constraint: "brand_domains_grace" };
  assert.deepEqual(await pgFailure(makeBrandDomain(ctx, { brand, status: "failing", verifiedAt: VERIFIED_AT })), grace);
  assert.deepEqual(await pgFailure(makeBrandDomain(ctx, { brand, graceUntil: VERIFIED_AT })), grace);
  await makeBrandDomain(ctx, { brand, status: "failing", verifiedAt: VERIFIED_AT, graceUntil: VERIFIED_AT });
});
