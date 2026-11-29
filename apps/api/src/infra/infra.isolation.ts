import { emailOutbox } from "@marquekey/db/emails";
import { idempotencyKeys } from "@marquekey/db/idempotency";
import { instanceSettings } from "@marquekey/db/settings";
import { type FixtureContext, fixtureId } from "@marquekey/db/testing/fixtures";
import { fixtureHash, fixtureSealed } from "@marquekey/db/testing/values";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { vendorKek } from "@marquekey/db/vendors";
import { drizzle } from "drizzle-orm/postgres-js";

const FIXTURE_AT = new Date("2026-01-01T00:00:00Z");
const RETIRED_KEK_VERSION = 1_000;
const SEEDED_PRODUCTS_PER_VENDOR = 1_000;

export async function seed(ctx: FixtureContext) {
  await makeVendor(ctx);
  const { vendorId, mode } = ctx.tenant;
  const db = drizzle(ctx.sql);
  await db
    .insert(instanceSettings)
    .values({ key: "products.maxPerVendor", value: SEEDED_PRODUCTS_PER_VENDOR })
    .onConflictDoNothing();
  await db
    .insert(vendorKek)
    .values({ vendorId, version: RETIRED_KEK_VERSION, wrappedDek: fixtureSealed(ctx.random), status: "destroyed" })
    .onConflictDoNothing();
  await db.insert(idempotencyKeys).values({
    vendorId,
    mode,
    credential: fixtureId(ctx.random, "key_"),
    key: ctx.random.bytes(8).toString("hex"),
    requestHash: fixtureHash(ctx.random),
    response: fixtureSealed(ctx.random),
    statusCode: 201,
  });
  await db.insert(emailOutbox).values({
    id: fixtureId(ctx.random, "out_"),
    vendorId,
    mode,
    payloadEnc: fixtureSealed(ctx.random),
    nextAttemptAt: FIXTURE_AT,
  });
}
