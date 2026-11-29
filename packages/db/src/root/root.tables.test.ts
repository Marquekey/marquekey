import { expect, test } from "bun:test";
import { decodePublicKey, thumbprint } from "@marquekey/format/sign";
import { createTestDatabase } from "../testing/database.ts";
import { fixtureCompositePublicKey, seededRandom } from "../testing/fixtures.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { migrateRootForTests } from "../testing/root.database.ts";

const HASH = "a".repeat(64);

test("the root database keys each root by the thumbprint of its public key, keeps both revocation columns, only known signatures and composite distribution issuer keys", async () => {
  const database = await createTestDatabase("root_tables");
  try {
    await migrateRootForTests(database.url);
    const { sql } = database;
    const random = seededRandom("root_tables");
    const first = `mk_pub_test_${fixtureCompositePublicKey(random)}`;
    const key = (publicKey: string, mode = "test") =>
      sql`insert into root_keys (vendor_id, product_id, mode, public_key, private_key)
          values ('ven_1', 'prod_1', ${mode}, ${publicKey}, 'seed')`;
    await key(first);
    const [stored] = await sql<{ kid: string }[]>`select kid from root_keys`;
    const k1 = stored?.kid ?? "";
    expect(k1).toBe(await thumbprint(decodePublicKey(first).publicKey));
    expect(await pgFailure(key(first.replace("mk_pub_test_", "mk_pub_live_"), "live"))).toEqual({
      code: "23505",
      constraint: "root_keys_pkey",
    });
    expect(await pgFailure(key(first.slice(0, -1)))).toEqual({
      code: "23514",
      constraint: "root_keys_public_key_format",
    });
    expect(
      await pgFailure(sql`insert into root_keys (kid, vendor_id, product_id, mode, public_key, private_key)
          values ('k2', 'ven_1', 'prod_1', 'test', ${`mk_pub_test_${fixtureCompositePublicKey(random)}`}, 'seed')`),
    ).toMatchObject({ code: "428C9" });
    expect(await pgFailure(key(`mk_pub_dev_${fixtureCompositePublicKey(random)}`, "dev"))).toEqual({
      code: "23514",
      constraint: "root_keys_mode_known",
    });
    expect(await pgFailure(sql`update root_keys set revocation = 'a.b.c' where kid = ${k1}`)).toEqual({
      code: "23514",
      constraint: "root_keys_revocation_revocation_seq",
    });
    await sql`insert into users (id, email, password_hash) values ('usr_1', 'owner@example.com', 'hash')`;
    const signature = (typ: string, rootKid: string, hash = HASH) =>
      sql`insert into root_signatures (id, root_kid, typ, subject, token_sha256, signed_at, signed_by)
          values (${`rsig_${typ}${rootKid}${hash.slice(0, 2)}`}, ${rootKid}, ${typ}, 'iss_1', ${hash}, now(), 'usr_1')`;
    await signature("issuer+jwt", k1);
    await signature("brand+jwt", k1);
    expect((await pgFailure(signature("license+jwt", k1)))?.constraint).toBe("root_signatures_typ_known");
    expect((await pgFailure(signature("issuer+jwt", "k9")))?.code).toBe("23503");
    expect((await pgFailure(signature("issuer+jwt", k1, "XY")))?.constraint).toBe(
      "root_signatures_token_sha256_format",
    );
    const distributionIssuer = (kid: string, publicKey: string) =>
      sql`insert into distribution_issuers (kid, root_kid, public_key, private_key, certificate, exp)
          values (${kid}, ${k1}, ${publicKey}, 'seed', 'a.b.c', now())`;
    await distributionIssuer("dis_1", fixtureCompositePublicKey(random));
    expect(await pgFailure(distributionIssuer("dis_2", fixtureCompositePublicKey(random).slice(0, -1)))).toEqual({
      code: "23514",
      constraint: "distribution_issuers_public_key_format",
    });
    expect(await pgFailure(distributionIssuer("dis_3", first))).toEqual({
      code: "23514",
      constraint: "distribution_issuers_public_key_format",
    });
  } finally {
    await database.drop();
  }
});
