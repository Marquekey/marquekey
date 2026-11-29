import { createDb } from "@marquekey/db";
import { singleConnection } from "@marquekey/db/client";
import { DEV_VENDOR, seedDev } from "@marquekey/db/seed-dev";
import { loadConfig } from "../config.ts";
import { createDeps } from "../deps.ts";
import { devSeeds } from "../seeds.registry.ts";

const config = loadConfig();
const sql = singleConnection(config.DATABASE_URL);
const pool = createDb(config.DATABASE_URL, { max: 2 });
try {
  const result = await seedDev(sql, { now: new Date(), sessionSecret: config.MARQUEKEY_SESSION_SECRET });
  if (!result.seeded) {
    console.log(`vendor ${DEV_VENDOR.slug} already seeded (${result.vendorId})`);
  } else {
    const deps = createDeps(config, pool.db);
    console.log(`seeded vendor ${result.vendorId}`);
    console.log(`owner: ${result.owner.email}`);
    console.log(`password: ${result.owner.password}`);
    console.log(`authenticator app: ${result.owner.totpUri}`);
    console.log(`recovery codes: ${result.owner.recoveryCodes.join(" ")}`);
    for (const seed of await devSeeds()) {
      for (const line of await seed.run(deps, result)) {
        console.log(line);
      }
    }
  }
} finally {
  await sql.end({ timeout: 5 });
  await pool.close();
}
