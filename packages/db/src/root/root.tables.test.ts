import { expect, test } from "bun:test";
import { createTestDatabase } from "../testing/database.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { migrateRootForTests } from "../testing/root.database.ts";

const HASH = "a".repeat(64);

test("the root database keeps one row per public key, both revocation columns and only known signatures", async () => {
  const database = await createTestDatabase("root_tables");
  try {
    await migrateRootForTests(database.url);
    const { sql } = database;
    const key = (kid: string, publicKey: string, mode = "test") =>
      sql`insert into root_keys (kid, vendor_id, product_id, mode, public_key, private_key)
          values (${kid}, 'ven_1', 'prod_1', ${mode}, ${publicKey}, 'seed')`;
    await key("k1", "mk_pub_test_a");
    expect(await pgFailure(key("k2", "mk_pub_test_a"))).toEqual({
      code: "23505",
      constraint: "root_keys_public_key_key",
    });
    expect(await pgFailure(key("k3", "mk_pub_dev_b", "dev"))).toEqual({
      code: "23514",
      constraint: "root_keys_mode_known",
    });
    expect(await pgFailure(sql`update root_keys set revocation = 'a.b.c' where kid = 'k1'`)).toEqual({
      code: "23514",
      constraint: "root_keys_revocation_revocation_seq",
    });
    await sql`insert into users (id, email, password_hash) values ('usr_1', 'owner@example.com', 'hash')`;
    const signature = (typ: string, rootKid: string, hash = HASH) =>
      sql`insert into root_signatures (id, root_kid, typ, subject, token_sha256, signed_at, signed_by)
          values (${`rsig_${typ}${rootKid}${hash.slice(0, 2)}`}, ${rootKid}, ${typ}, 'iss_1', ${hash}, now(), 'usr_1')`;
    await signature("issuer+jwt", "k1");
    await signature("brand+jwt", "k1");
    expect((await pgFailure(signature("license+jwt", "k1")))?.constraint).toBe("root_signatures_typ_known");
    expect((await pgFailure(signature("issuer+jwt", "k9")))?.code).toBe("23503");
    expect((await pgFailure(signature("issuer+jwt", "k1", "XY")))?.constraint).toBe(
      "root_signatures_token_sha256_format",
    );
  } finally {
    await database.drop();
  }
});
