import { afterAll, beforeAll, expect, test } from "bun:test";
import { decodePublicKey, generateSigningKey, thumbprint } from "@marquekey/format/sign";
import type { Sql } from "postgres";
import { makeRelay } from "../testing/airgap.factory.ts";
import { createTestDatabase, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, type FixtureContext, fixtureCompositePublicKey } from "../testing/fixtures.ts";
import { makeKmsKey } from "../testing/kms.factory.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeIssuerKey, makeRoot } from "../testing/trust.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

beforeAll(async () => {
  database = await createTestDatabase("public_key_kid");
  await migrateForTests(database.url);
  sql = database.sql;
}, 120_000);

afterAll(async () => {
  await database?.drop();
}, 60_000);

async function tenant(): Promise<FixtureContext> {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

async function kidOf(table: "roots" | "relays" | "kms_keys", id: string): Promise<string> {
  const [row] = await sql<{ kid: string }[]>`select kid from ${sql(table)} where id = ${id}`;
  return row?.kid ?? "";
}

test("the database computes the kid of a composite key as its RFC 7638 thumbprint", async () => {
  const ctx = await tenant();
  const { publicKey } = await generateSigningKey();
  const prefixed = `mk_pub_test_${publicKey}`;
  const expected = await thumbprint(decodePublicKey(prefixed).publicKey);
  expect(expected).toHaveLength(43);

  const root = await makeRoot(ctx, { publicKey: prefixed });
  const relay = await makeRelay(ctx, { publicKey });
  const kmsKey = await makeKmsKey(ctx, { publicKey });

  expect(await kidOf("roots", root.id)).toBe(expected);
  expect(await kidOf("relays", relay.id)).toBe(expected);
  expect(await kidOf("kms_keys", kmsKey.id)).toBe(expected);
});

test("a key used by a root of one mode cannot be a root of another mode or product", async () => {
  const first = await tenant();
  const second = await tenant();
  const key = fixtureCompositePublicKey(first.random);
  await makeRoot(first, { publicKey: `mk_pub_test_${key}`, status: "retired" });
  expect(await pgFailure(makeRoot(second, { publicKey: `mk_pub_live_${key}`, status: "retired" }))).toEqual({
    code: "23505",
    constraint: "roots_kid_key",
  });
});

test("two KMS keys of one vendor cannot share a public key", async () => {
  const ctx = await tenant();
  const publicKey = fixtureCompositePublicKey(ctx.random);
  await makeKmsKey(ctx, { publicKey });
  expect(await pgFailure(makeKmsKey(ctx, { publicKey }))).toEqual({
    code: "23505",
    constraint: "kms_keys_vendor_kid",
  });
});

test("public key columns accept only the composite shape", async () => {
  const ctx = await tenant();
  const key = fixtureCompositePublicKey(ctx.random);
  const short = key.slice(1);
  const recipient = `age1${key.slice(4)}`;

  for (const publicKey of [short, `${key}A`]) {
    expect(await pgFailure(makeRelay(ctx, { publicKey }))).toEqual({
      code: "23514",
      constraint: "relays_public_key_format",
    });
    expect(await pgFailure(makeKmsKey(ctx, { publicKey }))).toEqual({
      code: "23514",
      constraint: "kms_keys_public_key_format",
    });
    expect(await pgFailure(makeIssuerKey(ctx, { publicKey }))).toEqual({
      code: "23514",
      constraint: "issuer_keys_public_key_format",
    });
  }
  expect(await pgFailure(makeRelay(ctx, { publicKey: recipient.slice(0, 2645) }))).toEqual({
    code: "23514",
    constraint: "relays_public_key_format",
  });
  expect(await pgFailure(makeRelay(ctx, { publicKey: `\\101${key.slice(4)}` }))).toEqual({
    code: "23514",
    constraint: "relays_public_key_format",
  });
  expect(await pgFailure(makeRelay(ctx, { publicKey: `\\z${key.slice(2)}` }))).toEqual({
    code: "22P02",
    constraint: undefined,
  });
  expect(await pgFailure(makeIssuerKey(ctx, { publicKey: `\\${key.slice(1)}` }))).toEqual({
    code: "23514",
    constraint: "issuer_keys_public_key_format",
  });

  for (const publicKey of [
    `mk_pub_test_${short}`,
    `mk_pub_live_${key}A`,
    `mk_pub_dev_${key}A`,
    key,
    `mk_pub_x_${key}`,
  ]) {
    expect(await pgFailure(makeRoot(ctx, { publicKey, status: "retired" }))).toEqual({
      code: "23514",
      constraint: "roots_public_key_format",
    });
  }
  expect(await pgFailure(makeRoot(ctx, { publicKey: `mk_pub_dev_${key}`, status: "retired" }))).toBeUndefined();
});
