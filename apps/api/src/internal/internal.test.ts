import { expect, test } from "bun:test";
import { productHosts } from "@marquekey/db/product-hosts";
import { instanceSettings } from "@marquekey/db/settings";
import { createFixtureContext } from "@marquekey/db/testing/fixtures";
import { makeProduct } from "@marquekey/db/testing/products.factory";
import { makeVendor } from "@marquekey/db/testing/vendors.factory";
import { newId } from "@marquekey/platform/ids";
import { eq, sql } from "drizzle-orm";
import { FIXED_NOW, useHarness } from "../infra/testing.ts";
import { INTERNAL_HEADER, storeTlsAskSecret } from "./internal.service.ts";

const harness = useHarness("internal");
const SECRET = "s".repeat(48);

async function host(name: string, verified: boolean) {
  const ctx = createFixtureContext(harness.sql, { seed: `internal:${name}` });
  await makeVendor(ctx);
  await makeProduct(ctx);
  await harness.db.insert(productHosts).values({
    id: newId("host_", FIXED_NOW),
    vendorId: ctx.tenant.vendorId,
    productId: ctx.tenant.productId,
    host: name,
    source: "txt",
    verificationToken: "token",
    verifiedAt: verified ? FIXED_NOW : null,
  });
}

const ask = (domain: string, secret?: string) =>
  harness.request(null, "GET", `/v1/internal/tls-allowed?domain=${encodeURIComponent(domain)}`, undefined, {
    headers: secret === undefined ? {} : { [INTERNAL_HEADER]: secret },
  });

const RATE_LIMIT_TIMEOUT = 30_000;

test("tls-allowed answers 404 without the secret, even before it is set", async () => {
  expect((await ask("store.example.com")).status).toBe(404);
  await storeTlsAskSecret(harness.deps, SECRET);
  expect((await ask("store.example.com")).status).toBe(404);
  expect((await ask("store.example.com", "wrong")).status).toBe(404);
});

test("tls-allowed allows only verified product hosts", async () => {
  await storeTlsAskSecret(harness.deps, SECRET);
  await host("licenses.example.com", true);
  await host("pending.example.com", false);
  expect((await ask("licenses.example.com", SECRET)).status).toBe(200);
  expect((await ask("LICENSES.example.com", SECRET)).status).toBe(200);
  expect((await ask("pending.example.com", SECRET)).status).toBe(404);
  expect((await ask("unknown.example.com", SECRET)).status).toBe(404);
  const missing = await harness.request(null, "GET", "/v1/internal/tls-allowed", undefined, {
    headers: { [INTERNAL_HEADER]: SECRET },
  });
  expect(missing.status).toBe(404);
});

test(
  "tls-allowed answers 404 once the IP passes its rate limit",
  async () => {
    await storeTlsAskSecret(harness.deps, SECRET);
    await host("limited.example.com", true);
    await harness.db.execute(sql`delete from rate_limits`);
    await harness.db
      .insert(instanceSettings)
      .values({ key: "rateLimit.tlsAllowedPerIpPerMinute", value: 60 })
      .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 60 } });
    try {
      let last = 0;
      for (let index = 0; index < 61; index++) {
        last = (await ask("limited.example.com", SECRET)).status;
      }
      expect(last).toBe(404);
    } finally {
      await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "rateLimit.tlsAllowedPerIpPerMinute"));
    }
  },
  RATE_LIMIT_TIMEOUT,
);
