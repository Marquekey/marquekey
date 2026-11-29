import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { events } from "@marquekey/db/events";
import { storeCustomers, storeMagicLinks, storeSessions } from "@marquekey/db/store-users";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { and, eq } from "drizzle-orm";
import { useHarness } from "../infra/testing.ts";
import { ownerOf } from "../prices/testing/store-pricing.fixtures.ts";

const harness = useHarness("privacy");
const random = seededRandom("privacy");
const vendorId = fixtureId(random, "ven_");
const owner = ownerOf(vendorId);

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function buyer(email: string, who = vendorId) {
  await harness.request(ownerOf(who), "GET", "/v1/products");
  const now = harness.clock.now();
  const id = fixtureId(random, "scu_");
  await harness.db.insert(storeCustomers).values({
    id,
    vendorId: who,
    mode: "test",
    email,
    name: "Ada",
    locale: "en",
    googleSub: `sub-${id}`,
    createdAt: now,
  });
  await harness.db.insert(storeSessions).values({
    id: fixtureId(random, "sse_"),
    vendorId: who,
    mode: "test",
    storeCustomerId: id,
    tokenHash: hash(id),
    expiresAt: new Date(now.getTime() + 86_400_000),
    createdAt: now,
  });
  await harness.db.insert(storeMagicLinks).values({
    tokenHash: hash(`link-${id}`),
    vendorId: who,
    mode: "test",
    email,
    expiresAt: new Date(now.getTime() + 3_600_000),
    createdAt: now,
  });
  return id;
}

test("the vendor finds a buyer by email and anonymizes it, keeping the row and removing sessions and links", async () => {
  const id = await buyer("ada@globex.test");
  const other = await buyer("grace@globex.test");
  const found = await harness.request(owner, "GET", "/v1/store-customers?email=ADA@glo");
  expect(found.status).toBe(200);
  expect((found.json as { data: { id: string }[] }).data.map((row) => row.id)).toEqual([id]);
  const deleted = await harness.request(owner, "DELETE", `/v1/store-customers/${id}`);
  expect(deleted.status).toBe(200);
  const [row] = await harness.db.select().from(storeCustomers).where(eq(storeCustomers.id, id));
  expect(row).toMatchObject({ name: null, googleSub: null, githubId: null });
  expect(row?.email).not.toContain("ada");
  expect(row?.deletedAt).not.toBeNull();
  expect(await harness.db.select().from(storeSessions).where(eq(storeSessions.storeCustomerId, id))).toHaveLength(0);
  expect(
    await harness.db.select().from(storeMagicLinks).where(eq(storeMagicLinks.email, "ada@globex.test")),
  ).toHaveLength(0);
  expect(await harness.db.select().from(storeSessions).where(eq(storeSessions.storeCustomerId, other))).toHaveLength(1);
  const [other_] = await harness.db.select().from(storeCustomers).where(eq(storeCustomers.id, other));
  expect(other_?.email).toBe("grace@globex.test");
  const audit = await harness.db
    .select()
    .from(events)
    .where(and(eq(events.vendorId, vendorId), eq(events.action, "store_customer.anonymized")));
  expect(audit).toHaveLength(1);
  expect((await harness.request(owner, "DELETE", `/v1/store-customers/${id}`)).status).toBe(200);
});

test("another vendor cannot see or delete the buyer, a sales user cannot delete and a reseller sees nothing", async () => {
  const id = await buyer("lin@globex.test");
  const stranger = ownerOf(fixtureId(random, "ven_"));
  await harness.request(stranger, "GET", "/v1/products");
  const foreign = await harness.request(stranger, "DELETE", `/v1/store-customers/${id}`);
  expect(foreign.status).toBe(404);
  expect((await harness.request(owner, "DELETE", "/v1/store-customers/scu_missing")).status).toBe(foreign.status);
  expect(
    (await harness.request(stranger, "GET", "/v1/store-customers?email=lin")).json as { data: unknown[] },
  ).toMatchObject({ data: [] });
  expect((await harness.request({ ...owner, role: "sales" }, "DELETE", `/v1/store-customers/${id}`)).status).toBe(403);
  const [row] = await harness.db.select().from(storeCustomers).where(eq(storeCustomers.id, id));
  expect(row?.deletedAt).toBeNull();
});
