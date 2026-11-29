import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createDb } from "@marquekey/db";
import { activationLinks } from "@marquekey/db/activation-links";
import { activations } from "@marquekey/db/activations";
import { vendorSubscriptions } from "@marquekey/db/cloud-billing";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { events } from "@marquekey/db/events";
import { licenseDocuments } from "@marquekey/db/licenses";
import { productHosts } from "@marquekey/db/product-hosts";
import { products } from "@marquekey/db/products";
import { API_ROLE, enableRowLevelSecurity, runtimeRoleStatements } from "@marquekey/db/rls";
import { instanceSettings } from "@marquekey/db/settings";
import { vendorTables } from "@marquekey/db/tables";
import { makeCustomer } from "@marquekey/db/testing/customers.factory";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeProductHost } from "@marquekey/db/testing/products.factory";
import { seedProduct } from "@marquekey/db/testing/seed-product";
import { makeSubscription } from "@marquekey/db/testing/subscriptions.factory";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { createActivationRequest, signInstanceRequest } from "@marquekey/format/sign";
import { addDays, numericDate } from "@marquekey/platform/time";
import { and, eq, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  activationFixtures,
  type Instance,
  instanceKeyOf,
  type Licensed,
  newInstance,
} from "../activations/testing/activations.fixtures.ts";
import { localPath, vendorArtifactDirectory } from "../artifacts/artifacts.storage.ts";
import { type BillingLab, openBillingLab } from "../cloud-billing/test/cloud-billing.lab.ts";
import { useDataBucket } from "../cloud-data/testing/cloud-data.bucket.ts";
import { assertNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { leaveDeleting } from "../cloud-vendors/cloud-vendors.service.ts";
import type { Deps } from "../infra/context.ts";
import { servedSite } from "../infra/host-routing.ts";
import { fixtureContextOf } from "../infra/testing/fixtures.ts";
import type { FakeStripe } from "../infra/testing/stripe.fake.ts";
import {
  discoverIsolationSeeds,
  runIsolationSeeds,
  type TestPrincipal,
  type TestResponse,
  useHarness,
} from "../infra/testing.ts";
import { createCloudVendor } from "../vendors/vendors.service.ts";
import { runVendorPurges } from "./vendor-deletion.erase.ts";

const VENDOR_DOMAIN = "vendors.test";
const GRACE_DAYS = 30;
const REFRESH_DAYS = 180;

const harness = useHarness("vendor_deletion");
useDataBucket(harness);
let lab: BillingLab;
let purgeDeps: Deps;
let addresses = 0;

beforeAll(async () => {
  lab = await openBillingLab(harness);
  await lab.insertKey();
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.vendorHostDomain", value: VENDOR_DOMAIN })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: VENDOR_DOMAIN } });
  for (const statement of runtimeRoleStatements(null)) {
    await harness.sql.unsafe(statement);
  }
  await enableRowLevelSecurity(harness.sql);
  const api = createDb(harness.config.DATABASE_URL, { max: 2, role: API_ROLE });
  purgeDeps = { ...lab.deps, db: api.db, owner: harness.db, rowLevelSecurity: true };
});

interface Deletion {
  slug: string;
  status: string;
  deletionRequestedAt: string | null;
  purgeAt: string | null;
  subscription: { status: string; cancelAtPeriodEnd: boolean } | null;
  customerSubscriptions: { connectionId: string; renewing: number }[];
  activeInstances: number;
}

const codeOf = (response: TestResponse) => (response.json as { code?: string } | null)?.code;

async function slugOf(vendorId: string) {
  const [row] = await harness.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  return row?.slug ?? "";
}

async function vendorRow(vendorId: string) {
  const [row] = await harness.db.select().from(vendors).where(eq(vendors.id, vendorId));
  if (!row) {
    throw new Error(`no vendor ${vendorId}`);
  }
  return row;
}

async function requestDeletion(owner: TestPrincipal, confirm?: string) {
  return lab.client.request(owner, "POST", "/v1/cloud/vendor/delete", {
    confirm: confirm ?? (await slugOf(owner.vendorId)),
  });
}

async function actionsOf(vendorId: string) {
  const rows = await harness.db.select({ action: events.action }).from(events).where(eq(events.vendorId, vendorId));
  return rows.map((row) => row.action);
}

async function purgeAll(deps: Deps) {
  for (let run = 0; run < 50; run += 1) {
    const outcome = await runVendorPurges(deps);
    if (outcome === "skipped" || outcome.pending === 0) {
      return outcome;
    }
  }
  throw new Error("the purge did not finish");
}

test("a subscription to a paid plan stops the deletion; canceled in Billing it starts, can be undone in the grace and the purge cancels it at once in Stripe", async () => {
  const owner = await lab.vendorOn();
  const subscriptionId = await lab.subscribe(owner, "starter");
  const blocked = await requestDeletion(owner);
  expect([blocked.status, codeOf(blocked)]).toEqual([409, "vendor_has_subscription"]);
  expect((await lab.client.request(owner, "POST", "/v1/cloud/billing/cancel")).status).toBe(200);
  const mistyped = await requestDeletion(owner, "another-vendor");
  expect([mistyped.status, codeOf(mistyped)]).toEqual([400, "invalid_request"]);

  const requested = await requestDeletion(owner);
  expect(requested.status).toBe(200);
  const at = harness.clock.now();
  expect(requested.json as Deletion).toMatchObject({
    status: "deleting",
    deletionRequestedAt: at.toISOString(),
    purgeAt: addDays(at, GRACE_DAYS).toISOString(),
    subscription: { cancelAtPeriodEnd: true },
  });
  await expect(assertNewSaleAllowed(harness.deps, { vendorId: owner.vendorId, mode: "live" })).rejects.toMatchObject({
    code: "checkout_unavailable",
  });
  const vendorHost = `${await slugOf(owner.vendorId)}.${VENDOR_DOMAIN}`;
  expect(await servedSite(harness.deps, vendorHost, "store")).toBeNull();
  expect((await servedSite(harness.deps, vendorHost))?.vendorId).toBe(owner.vendorId);
  const again = await requestDeletion(owner);
  expect([again.status, codeOf(again)]).toEqual([409, "invalid_transition"]);
  const canceled = await lab.client.request(owner, "POST", "/v1/cloud/vendor/delete/cancel");
  expect(canceled.json as Deletion).toMatchObject({ status: "active", deletionRequestedAt: null, purgeAt: null });
  expect(await actionsOf(owner.vendorId)).toEqual(
    expect.arrayContaining(["vendor.deletion_requested", "vendor.deletion_canceled"]),
  );

  expect((await requestDeletion(owner)).status).toBe(200);
  harness.clock.advance((GRACE_DAYS + 1) * 86_400_000);
  const late = await lab.client.request(owner, "POST", "/v1/cloud/vendor/delete/cancel");
  expect([late.status, codeOf(late)]).toEqual([409, "invalid_transition"]);
  expect(await purgeAll(lab.deps)).toMatchObject({ pending: 0 });
  expect((lab.fake.objectOf(subscriptionId) as { status: string }).status).toBe("canceled");
  expect((await vendorRow(owner.vendorId)).status).toBe("deleted");
  expect(await actionsOf(owner.vendorId)).toEqual([]);
});

test("the owner of a suspended vendor deletes it and canceling goes back to suspended; a vendor that is moving can't be deleted", async () => {
  const owner = await lab.vendorOn();
  await harness.db
    .insert(vendorSuspensions)
    .values({ vendorId: owner.vendorId, reason: "abuse", at: harness.clock.now() });
  await harness.db.update(vendors).set({ status: "suspended" }).where(eq(vendors.id, owner.vendorId));
  expect((await requestDeletion(owner)).status).toBe(200);
  const canceled = await lab.client.request(owner, "POST", "/v1/cloud/vendor/delete/cancel");
  expect((canceled.json as Deletion).status).toBe("suspended");

  const moving = await lab.vendorOn();
  await harness.db.update(vendors).set({ status: "moving" }).where(eq(vendors.id, moving.vendorId));
  const refused = await requestDeletion(moving);
  expect([refused.status, codeOf(refused)]).toEqual([409, "vendor_moving"]);
});

test("canceling the deletion of a Dev vendor after creating another one answers free_vendor_limit and the vendor stays in deletion", async () => {
  const first = await lab.vendorOn();
  const { userId } = await harness.preparePrincipal(first);
  const owner = { ...first, userId };
  expect((await requestDeletion(owner)).status).toBe(200);
  await harness.db.transaction((tx) => createCloudVendor(lab.deps, tx, { userId, vendorName: "Second Dev" }));
  const refused = await lab.client.request(owner, "POST", "/v1/cloud/vendor/delete/cancel");
  expect([refused.status, codeOf(refused)]).toEqual([409, "free_vendor_limit"]);
  expect((await vendorRow(owner.vendorId)).status).toBe("deleting");
});

test("only the owner reads and starts the deletion", async () => {
  const owner = await lab.vendorOn();
  for (const role of ["admin", "developer", "viewer"] as const) {
    const member = { ...owner, role };
    expect((await lab.client.request(member, "GET", "/v1/cloud/vendor/delete")).status).toBe(403);
    expect((await requestDeletion(member)).status).toBe(403);
  }
});

test("renewing subscriptions of the customers stop the deletion until they are canceled at the end of their period", async () => {
  const stripe = lab.deps.stripe as FakeStripe;
  const owner = harness.principal({ mode: "live", role: "owner" });
  const ctx = fixtureContextOf(harness, "vendor-deletion:stripe", { vendorId: owner.vendorId, mode: "live" });
  await seedProduct(ctx);
  const connected = await lab.client.request(owner, "POST", "/v1/stripe/connections", {
    secretKey: `rk_live_Key0001${"x".repeat(24)}`,
  });
  expect(connected.status).toBe(201);
  const connectionId = (connected.json as { connection: { id: string } }).connection.id;
  const license = await makeLicense(ctx, { plan: await makePlan(ctx), customer: await makeCustomer(ctx) });
  const subscription = await makeSubscription(ctx, {
    license,
    connection: { id: connectionId } as never,
    currentPeriodStart: harness.clock.now(),
    currentPeriodEnd: addDays(harness.clock.now(), 20),
  });

  const view = await lab.client.request(owner, "GET", "/v1/cloud/vendor/delete");
  expect((view.json as Deletion).customerSubscriptions).toEqual([
    expect.objectContaining({ connectionId, renewing: 1 }),
  ]);
  const blocked = await requestDeletion(owner);
  expect([blocked.status, codeOf(blocked)]).toEqual([409, "stripe_in_use"]);
  const canceled = await lab.client.request(owner, "POST", "/v1/cloud/vendor/delete/customer-subscriptions/cancel");
  expect(canceled.status).toBe(200);
  expect((canceled.json as Deletion).customerSubscriptions).toEqual([]);
  expect(stripe.subscriptionUpdates).toContainEqual(
    expect.objectContaining({ id: subscription.stripeSubscriptionId, params: { cancel_at_period_end: true } }),
  );
  expect((await requestDeletion(owner)).status).toBe(200);
});

let instances = 0;
async function signedRefresh(host: string, setup: Licensed, instance: Instance) {
  instances += 1;
  const url = `http://${host}/v1/instance/refresh`;
  const headers = await signInstanceRequest({
    method: "POST",
    url,
    body: "{}",
    license: setup.license.id,
    epoch: 0,
    jwk: instance.key.jwk,
    privateKey: instance.key.signingKey,
    now: numericDate(harness.clock.now()),
  });
  harness.clock.advance(60_000);
  addresses += 1;
  return harness.request(null, "POST", url, {}, { headers, ip: `198.51.100.${addresses + instances}` });
}

async function rowsOf(vendorId: string) {
  const counts: Record<string, number> = {};
  for (const table of await vendorTables()) {
    const name = getTableConfig(table).name;
    const [row] = await harness.db.execute<{ total: number }>(
      sql`select count(*)::int as total from ${sql.identifier(name)} where vendor_id = ${vendorId}`,
    );
    counts[name] = row?.total ?? 0;
  }
  return counts;
}

test("the purge deletes every row of the vendor in batches with marquekey_api bound to the vendor, keeps the tombstone and its hosts, and its instances get vendor_closed until reserved_until", async () => {
  const fixtures = activationFixtures(harness);
  const setup = await fixtures.licensed();
  const other = await fixtures.licensed();
  const vendorId = setup.scope.vendorId;
  const instance = await newInstance();
  const slug = await slugOf(vendorId);
  const vendorHost = `${slug}.${VENDOR_DOMAIN}`;
  const previousHost = `${slug}-before.${VENDOR_DOMAIN}`;
  await harness.db
    .update(vendors)
    .set({ previousSlug: `${slug}-before`, slugAliasUntil: addDays(harness.clock.now(), 2 * REFRESH_DAYS) })
    .where(eq(vendors.id, vendorId));
  await harness.db
    .update(products)
    .set({ srcUrl: `https://${vendorHost}` })
    .where(and(eq(products.vendorId, vendorId), eq(products.id, setup.scope.productId)));
  const { token } = await fixtures.activationRequest(setup, instance);
  const activated = await harness.request(null, "POST", `http://${vendorHost}/v1/instance/activate`, {
    request: token,
  });
  expect(activated.status).toBe(201);
  const [document] = await harness.db
    .select({ srcHost: licenseDocuments.srcHost })
    .from(licenseDocuments)
    .where(eq(licenseDocuments.vendorId, vendorId));
  const host = document?.srcHost ?? new URL(harness.config.MARQUEKEY_PUBLIC_URL).hostname;
  expect(host).toBe(vendorHost);
  const seeds = await discoverIsolationSeeds();
  await runIsolationSeeds(
    harness.sql,
    seeds,
    [
      { label: `${vendorId}:test`, tenant: { vendorId, mode: "test" } },
      { label: `${vendorId}:live`, tenant: { vendorId, mode: "live" } },
      { label: `${other.scope.vendorId}:test`, tenant: { vendorId: other.scope.vendorId, mode: "test" } },
    ],
    harness.sealForFixtures,
  );
  const ownHost = await makeProductHost(
    fixtureContextOf(harness, "vendor-deletion:host", { vendorId, productId: setup.scope.productId, mode: "test" }),
    { verifiedAt: harness.clock.now() },
  );
  await harness.db
    .update(vendorSubscriptions)
    .set({ status: "canceled", stripeSubscriptionId: null })
    .where(eq(vendorSubscriptions.vendorId, vendorId));
  const before = await rowsOf(vendorId);
  const untouched = await rowsOf(other.scope.vendorId);
  expect(Object.values(before).filter((total) => total > 0).length).toBeGreaterThan(60);
  expect(before.events).toBeGreaterThan(0);

  const requestedAt = harness.clock.now();
  await harness.db
    .update(vendors)
    .set({ status: "deleting", deletionRequestedAt: requestedAt })
    .where(eq(vendors.id, vendorId));
  const inGrace = await signedRefresh(host, setup, instance);
  expect(inGrace.status).toBe(200);
  expect((inGrace.json as { reason?: string }).reason).toBeUndefined();
  await runVendorPurges(purgeDeps);
  expect((await vendorRow(vendorId)).status).toBe("deleting");

  harness.clock.advance(GRACE_DAYS * 86_400_000);
  const closedBeforePurge = await signedRefresh(host, setup, instance);
  expect(closedBeforePurge.json).toMatchObject({ serverStatus: "active", reason: "vendor_closed", changed: false });
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.deletion.purgeBatchesPerRun", value: 3 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 3 } });
  const purgeStartedAt = harness.clock.now();
  await runVendorPurges(purgeDeps);
  expect((await vendorRow(vendorId)).status).toBe("deleting");
  await harness.db
    .insert(instanceSettings)
    .values({ key: "cloud.deletion.graceDays", value: 60 })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: 60 } });
  const lateCancel = await harness.db
    .transaction((tx) => leaveDeleting(tx, vendorId, harness.clock.now()))
    .catch((error: unknown) => error);
  expect(lateCancel).toMatchObject({ code: "invalid_transition" });
  await purgeAll(purgeDeps);
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.deletion.graceDays"));

  const after = await rowsOf(vendorId);
  expect(Object.entries(after).filter(([, total]) => total > 0)).toEqual([]);
  expect(await rowsOf(other.scope.vendorId)).toEqual(untouched);
  expect(await harness.db.select().from(vendorKek).where(eq(vendorKek.vendorId, vendorId))).toEqual([]);
  const tombstone = await vendorRow(vendorId);
  expect(tombstone).toMatchObject({
    status: "deleted",
    slug: host.slice(0, -VENDOR_DOMAIN.length - 1),
    reservedUntil: addDays(purgeStartedAt, REFRESH_DAYS),
  });
  expect(tombstone.reservedHosts).toContain(ownHost.host);

  const closed = await signedRefresh(host, setup, instance);
  expect([closed.status, closed.json]).toEqual([
    200,
    expect.objectContaining({ serverStatus: "active", reason: "vendor_closed", changed: false }),
  ]);
  expect((closed.json as { bundle?: string }).bundle).toBeUndefined();
  const aliased = await signedRefresh(previousHost, setup, instance);
  expect(aliased.json).toMatchObject({ serverStatus: "active", reason: "vendor_closed", changed: false });
  const otherCtx = fixtureContextOf(harness, "vendor-deletion:taken", {
    vendorId: other.scope.vendorId,
    productId: other.scope.productId,
    mode: "test",
  });
  const taken = await makeProductHost(otherCtx, { host: ownHost.host, verifiedAt: harness.clock.now() }).catch(
    (error: unknown) => error,
  );
  expect(String((taken as { cause?: unknown }).cause ?? taken)).toContain("reserved by a deleted vendor");

  harness.clock.set(addDays(purgeStartedAt, REFRESH_DAYS));
  expect((await signedRefresh(host, setup, instance)).status).toBe(404);
  await runVendorPurges(purgeDeps);
  expect((await vendorRow(vendorId)).reservedHosts).toEqual([]);
  await makeProductHost(otherCtx, { host: ownHost.host, verifiedAt: harness.clock.now() });
  const [reused] = await harness.db
    .select()
    .from(productHosts)
    .where(and(eq(productHosts.host, ownHost.host), eq(productHosts.vendorId, other.scope.vendorId)));
  expect(reused).toBeDefined();
}, 240_000);

async function setInstanceSetting(key: string, value: unknown) {
  await harness.db
    .insert(instanceSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

test("after the grace, activate and the redeem of a link sign nothing, and a purge that spans several runs keeps answering vendor_closed", async () => {
  const fixtures = activationFixtures(harness);
  const setup = await fixtures.licensed();
  const vendorId = setup.scope.vendorId;
  const vendorHost = `${await slugOf(vendorId)}.${VENDOR_DOMAIN}`;
  await harness.db
    .update(products)
    .set({ srcUrl: `https://${vendorHost}` })
    .where(and(eq(products.vendorId, vendorId), eq(products.id, setup.scope.productId)));
  const instance = await newInstance();
  const first = await fixtures.activationRequest(setup, instance);
  const activated = await harness.request(null, "POST", `http://${vendorHost}/v1/instance/activate`, {
    request: first.token,
  });
  expect(activated.status).toBe(201);
  const link = await harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/activation-links`);
  expect(link.status).toBe(201);
  const { id: linkId, code } = link.json as { id: string; code: string };
  await harness.db
    .update(activationLinks)
    .set({ expiresAt: addDays(harness.clock.now(), 2 * GRACE_DAYS) })
    .where(eq(activationLinks.id, linkId));
  await harness.db
    .update(vendorSubscriptions)
    .set({ status: "canceled", stripeSubscriptionId: null })
    .where(eq(vendorSubscriptions.vendorId, vendorId));
  await harness.db
    .update(vendors)
    .set({ status: "deleting", deletionRequestedAt: harness.clock.now() })
    .where(eq(vendors.id, vendorId));
  harness.clock.advance(GRACE_DAYS * 86_400_000 + 1000);

  const activationsOf = async () =>
    (await harness.db.select({ id: activations.id }).from(activations).where(eq(activations.vendorId, vendorId)))
      .length;
  const documentsOf = async () =>
    (
      await harness.db
        .select({ vendorId: licenseDocuments.vendorId })
        .from(licenseDocuments)
        .where(eq(licenseDocuments.vendorId, vendorId))
    ).length;
  const [activationsBefore, documentsBefore] = [await activationsOf(), await documentsOf()];
  const fresh = await fixtures.activationRequest(setup, await newInstance());
  const refused = await harness.request(
    null,
    "POST",
    `http://${vendorHost}/v1/instance/activate`,
    { request: fresh.token },
    { ip: "203.0.113.21" },
  );
  expect([refused.status, codeOf(refused), (refused.json as { bundle?: string }).bundle]).toEqual([
    404,
    "activation_not_found",
    undefined,
  ]);
  const { token: redeemToken } = await createActivationRequest({
    key: instanceKeyOf(await newInstance()),
    product: setup.scope.productId,
    mode: "test",
    credential: { activationCode: code },
    epoch: 0,
    hostname: "build-03.internal",
    now: numericDate(harness.clock.now()),
  });
  const redeemed = await harness.request(
    null,
    "POST",
    `http://${vendorHost}/v1/instance/activation-links/redeem`,
    { request: redeemToken },
    { ip: "203.0.113.22" },
  );
  expect([redeemed.status, codeOf(redeemed)]).toEqual([404, "activation_not_found"]);
  expect([await activationsOf(), await documentsOf()]).toEqual([activationsBefore, documentsBefore]);
  const [unused] = await harness.db.select().from(activationLinks).where(eq(activationLinks.id, linkId));
  expect(unused?.redeemedAt).toBeNull();

  await setInstanceSetting("cloud.deletion.purgeBatchesPerRun", 1);
  const answers = new Set<string>();
  let isMidPurgeSeen = false;
  for (let run = 0; run < 200; run += 1) {
    const response = await signedRefresh(vendorHost, setup, instance);
    const body = response.json as { reason?: string; code?: string; bundle?: string };
    answers.add(`${response.status} ${body.reason ?? body.code} ${body.bundle === undefined ? "" : "bundle"}`.trim());
    const status = (await vendorRow(vendorId)).status;
    isMidPurgeSeen ||= status === "deleting" && (await activationsOf()) === 0;
    if (status === "deleted") {
      break;
    }
    await runVendorPurges(purgeDeps);
  }
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "cloud.deletion.purgeBatchesPerRun"));
  expect(isMidPurgeSeen).toBe(true);
  expect([...answers]).toEqual(["200 vendor_closed"]);
}, 600_000);

test("the purge removes the local artifact files of the vendor and leaves those of other vendors", async () => {
  const [leaving, staying] = [await lab.vendorOn(), await lab.vendorOn()];
  const key = "test/prd_files/rel_files/fil_server";
  const [removed, kept] = [localPath(purgeDeps, leaving.vendorId, key), localPath(purgeDeps, staying.vendorId, key)];
  for (const path of [removed, kept]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "release binary");
  }
  await harness.db
    .update(vendors)
    .set({ status: "deleting", deletionRequestedAt: addDays(harness.clock.now(), -(GRACE_DAYS + 1)) })
    .where(eq(vendors.id, leaving.vendorId));
  await purgeAll(purgeDeps);
  expect((await vendorRow(leaving.vendorId)).status).toBe("deleted");
  expect(existsSync(vendorArtifactDirectory(purgeDeps, leaving.vendorId))).toBe(false);
  expect(existsSync(kept)).toBe(true);
});

test("the purge also empties a vendor table without a primary key and without cascade before the vendor is deleted", async () => {
  const [leaving, staying] = [await lab.vendorOn(), await lab.vendorOn()];
  await harness.sql.unsafe(
    "create table purge_without_key (vendor_id text not null references vendors (id), note text)",
  );
  try {
    await harness.sql`insert into purge_without_key (vendor_id, note) values
      (${leaving.vendorId}, 'a'), (${leaving.vendorId}, 'b'), (${staying.vendorId}, 'c')`;
    await harness.db
      .update(vendors)
      .set({ status: "deleting", deletionRequestedAt: addDays(harness.clock.now(), -(GRACE_DAYS + 1)) })
      .where(eq(vendors.id, leaving.vendorId));
    await purgeAll(purgeDeps);
    expect((await vendorRow(leaving.vendorId)).status).toBe("deleted");
    const left = await harness.sql<{ vendor_id: string }[]>`select vendor_id from purge_without_key`;
    expect(left.map((row) => row.vendor_id)).toEqual([staying.vendorId]);
  } finally {
    await harness.sql.unsafe("drop table purge_without_key");
  }
});
