import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { createOTP } from "@better-auth/utils/otp";
import { ROLES } from "@marquekey/platform/roles";
import { symmetricDecrypt, verifyPassword } from "better-auth/crypto";
import type { Sql } from "postgres";
import { DEV_CUSTOMERS, DEV_PRODUCTS, seedDev } from "./seed.dev.ts";
import { createTestDatabase, migrateForTests } from "./testing/database.ts";

const sessionSecret = randomBytes(32).toString("hex");
const sealedCodes = new Map<string, string>();

async function sealRecoveryCodes(json: string) {
  const sealed = `v2.1.${Buffer.from(json).toString("base64url")}.${randomBytes(16).toString("base64url")}`;
  sealedCodes.set(sealed, json);
  return sealed;
}

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("seed");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function count(table: string): Promise<number> {
  const [row] = await sql.unsafe<{ count: number }[]>(`select count(*)::int as count from ${table}`);
  return row?.count ?? 0;
}

test("the dev seed creates the vendor, a user per role, the products, test plans and customers once", async () => {
  const first = await seedDev(sql, { now: new Date(), sessionSecret, sealRecoveryCodes });
  assert.equal(first.seeded, true);
  const again = await seedDev(sql, { now: new Date(), sessionSecret, sealRecoveryCodes });
  assert.deepEqual(again, { seeded: false, vendorId: first.vendorId });
  assert.deepEqual(
    {
      vendors: await count("vendors"),
      users: await count("users"),
      memberships: await count("memberships"),
      twoFactors: await count("two_factors"),
      products: await count("products"),
      productModes: await count("product_modes"),
      liveOrNonTestPlans: await count("plans where mode <> 'test'"),
      plans: await count("plans"),
      customers: await count("customers"),
      contacts: await count("contacts"),
      licenses: await count("licenses where mode = 'test'"),
      licenseKeys: await count("license_keys where key_prefix like 'mk_lic_test_%'"),
    },
    {
      vendors: 1,
      users: ROLES.length,
      memberships: ROLES.length,
      twoFactors: 1,
      products: DEV_PRODUCTS.length,
      productModes: DEV_PRODUCTS.length * 2,
      liveOrNonTestPlans: 0,
      plans: DEV_PRODUCTS.length * 2,
      customers: DEV_CUSTOMERS.length,
      contacts: DEV_CUSTOMERS.length,
      licenses: DEV_PRODUCTS.length,
      licenseKeys: DEV_PRODUCTS.length,
    },
  );
  const [owner] = await sql<{ operator: boolean }[]>`select is_instance_operator as operator from users
    where email like 'owner@%'`;
  assert.deepEqual({ ...owner }, { operator: true });
});

test("the owner of the seed signs in with its password and the authenticator app sealed like better-auth does", async () => {
  const fresh = await createTestDatabase("seed_owner");
  try {
    await migrateForTests(fresh.url);
    const result = await seedDev(fresh.sql, { now: new Date(), sessionSecret, sealRecoveryCodes });
    assert.equal(result.seeded, true);
    if (!result.seeded) {
      return;
    }
    const [row] = await fresh.sql<{ password: string; secret: string; codes: string; enabled: boolean }[]>`
      select a.password, t.secret, t.backup_codes as codes, u.two_factor_enabled as enabled
      from users u join accounts a on a.user_id = u.id join two_factors t on t.user_id = u.id
      where u.email = ${result.owner.email} and a.provider_id = 'credential' and t.verified`;
    assert.ok(row);
    assert.equal(row.enabled, true);
    assert.equal(await verifyPassword({ hash: row.password, password: result.owner.password }), true);
    const secret = await symmetricDecrypt({ key: sessionSecret, data: row.secret });
    assert.equal(secret, result.owner.totpSecret);
    const code = await createOTP(secret).totp();
    assert.equal(await createOTP(result.owner.totpSecret).verify(code), true);
    assert.deepEqual(JSON.parse(sealedCodes.get(row.codes) ?? "null"), result.owner.recoveryCodes);
    assert.match(result.owner.totpUri, /^otpauth:\/\/totp\/Marquekey:/);
  } finally {
    await fresh.drop();
  }
});
