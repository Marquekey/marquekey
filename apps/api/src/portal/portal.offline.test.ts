import { expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { customers } from "@marquekey/db/customers";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { portalOfflineUploads } from "@marquekey/db/portal";
import { instanceSettings } from "@marquekey/db/settings";
import { planStoreTerms } from "@marquekey/db/store-pricing";
import { storeSettings } from "@marquekey/db/store-settings";
import { makeContact } from "@marquekey/db/testing/customers.factory";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { vendors } from "@marquekey/db/vendors";
import {
  createActivationRequest,
  createDeactivationRequest,
  createRefreshRequest,
  parseBundle,
  parseCompactJws,
} from "@marquekey/format/sign";
import { addDays, numericDate } from "@marquekey/platform/time";
import { eq } from "drizzle-orm";
import { type Instance, instanceKeyOf, newInstance } from "../activations/testing/activations.fixtures.ts";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { type Buyer, newBuyer, type Shop } from "../stripe-events/testing/stripe-events.fixtures.ts";
import { keyedLicense, offlineShop, portalCall } from "./testing/portal.fixtures.ts";

const harness = useHarness("portal_offline");
const random = seededRandom("portal_offline");

interface Answer {
  kind: string;
  activationId: string | null;
  bundle: string | null;
  renewAfter: string | null;
}

function call(s: Shop, who: Pick<Buyer, "cookie">, method: string, path: string, body?: unknown) {
  return portalCall(harness, s, who)(method, path, body);
}

function upload(s: Shop, who: Pick<Buyer, "cookie">, licenseId: string, request: string) {
  return call(s, who, "POST", `/v1/portal/licenses/${licenseId}/offline`, { request });
}

const now = () => numericDate(harness.clock.now());

function activationRequest(s: Shop, instance: Instance, licenseKey: string) {
  return createActivationRequest({
    key: instanceKeyOf(instance),
    product: s.productId,
    mode: "test",
    credential: { licenseKey },
    epoch: 0,
    now: now(),
  });
}

function leafOf(bundle: string) {
  const { leaf } = parseBundle(bundle, "license+jwt");
  return parseCompactJws(leaf, "license+jwt").payload as { req?: string; sub: string };
}

test("a manager activates, renews and deactivates by file, and every upload is recorded", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license, licenseKey } = await keyedLicense(harness, s, who);
  const detail = await call(s, who, "GET", `/v1/portal/licenses/${license.id}`);
  expect(detail.json).toMatchObject({ canUploadOffline: true });
  const instance = await newInstance();
  const activation = await activationRequest(s, instance, licenseKey);
  const activated = await upload(s, who, license.id, activation.token);
  expect(activated.status).toBe(200);
  const answer = activated.json as Answer;
  const activationId = String(answer.activationId);
  expect([answer.kind, activationId]).toEqual(["activation", expect.stringMatching(/^act_/)]);
  expect(leafOf(answer.bundle ?? "")).toMatchObject({ req: activation.fingerprint, sub: license.id });
  const replayed = await upload(s, who, license.id, activation.token);
  expect(replayed.status).toBe(409);

  harness.clock.advance(60_000);
  const refresh = await createRefreshRequest({
    key: instanceKeyOf(instance),
    product: s.productId,
    sub: license.id,
    epoch: 0,
    now: now(),
  });
  const refreshed = await upload(s, who, license.id, refresh.token);
  expect(refreshed.status).toBe(200);
  expect(refreshed.json).toMatchObject({ kind: "refresh", activationId });
  expect(leafOf((refreshed.json as Answer).bundle ?? "").req).toBe(refresh.fingerprint);

  harness.clock.advance(60_000);
  const leaving = await createDeactivationRequest({
    key: instanceKeyOf(instance),
    product: s.productId,
    sub: license.id,
    epoch: 0,
    now: now(),
  });
  const left = await upload(s, who, license.id, leaving.token);
  expect(left.status).toBe(200);
  expect(left.json).toEqual({ kind: "deactivation", activationId, bundle: null, renewAfter: null });
  const [row] = await harness.db.select().from(activations).where(eq(activations.id, activationId));
  expect(row?.status).toBe("deactivated");

  const uploads = await harness.db
    .select()
    .from(portalOfflineUploads)
    .where(eq(portalOfflineUploads.vendorId, s.vendorId));
  expect(uploads.map((entry) => [entry.kind, entry.storeCustomerId])).toEqual([
    ["activation", who.id],
    ["refresh", who.id],
    ["deactivation", who.id],
  ]);
  const events = await eventsOf(harness, s.vendorId, "portal.offline_uploaded");
  expect(events.map((event) => [event.actorType, event.actorId, (event.data as { kind: string }).kind])).toEqual([
    ["store_customer", who.id, "activation"],
    ["store_customer", who.id, "refresh"],
    ["store_customer", who.id, "deactivation"],
  ]);
  const [issued] = await eventsOf(harness, s.vendorId, "activation.offline_issued");
  expect(issued).toMatchObject({ actorType: "store_customer", actorId: who.id });
});

test("a viewer, a request for another license, a switched off page and a store plan without offline are refused", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license, licenseKey } = await keyedLicense(harness, s, who);
  const other = await keyedLicense(harness, s, who);
  const instance = await newInstance();
  const request = (await activationRequest(s, instance, licenseKey)).token;

  const viewer = await newBuyer(harness, s, random);
  const [customer] = await harness.db.select().from(customers).where(eq(customers.id, who.customerId));
  if (!customer) {
    throw new Error("no customer");
  }
  await makeContact(s.ctx, { customer, email: viewer.email, portalRole: "viewer" });
  const seen = await call(s, viewer, "GET", `/v1/portal/licenses/${license.id}`);
  expect(seen.json).toMatchObject({ canUploadOffline: false });
  expect((await upload(s, viewer, license.id, request)).json).toMatchObject({ code: "portal_forbidden" });

  const mismatch = await upload(s, who, other.license.id, request);
  expect([mismatch.status, mismatch.json]).toEqual([422, expect.objectContaining({ code: "license_mismatch" })]);

  const garbage = await upload(s, who, license.id, "not a request");
  expect([garbage.status, garbage.json]).toEqual([400, expect.objectContaining({ code: "invalid_request" })]);

  await harness.db
    .update(storeSettings)
    .set({ portalOfflineEnabled: false })
    .where(eq(storeSettings.productId, s.productId));
  const off = await upload(s, who, license.id, request);
  expect([off.status, off.json]).toEqual([404, expect.objectContaining({ code: "portal_disabled" })]);
  expect((await call(s, who, "GET", `/v1/portal/licenses/${license.id}`)).json).toMatchObject({
    canUploadOffline: false,
  });

  await harness.db
    .update(storeSettings)
    .set({ portalOfflineEnabled: true })
    .where(eq(storeSettings.productId, s.productId));
  await harness.db
    .update(licenseCommercial)
    .set({ channel: "store" })
    .where(eq(licenseCommercial.licenseId, license.id));
  await harness.db.update(planStoreTerms).set({ allowsOffline: false }).where(eq(planStoreTerms.planId, s.planId));
  const excluded = await upload(s, who, license.id, request);
  expect([excluded.status, excluded.json]).toEqual([409, expect.objectContaining({ code: "offline_not_included" })]);
  await harness.db
    .insert(planStoreTerms)
    .values({
      vendorId: s.vendorId,
      productId: s.productId,
      mode: "test",
      planId: s.planId,
      allowsOffline: true,
    })
    .onConflictDoUpdate({
      target: [planStoreTerms.vendorId, planStoreTerms.productId, planStoreTerms.mode, planStoreTerms.planId],
      set: { allowsOffline: true },
    });
  expect((await upload(s, who, license.id, request)).status).toBe(200);
  expect(
    await harness.db.select().from(portalOfflineUploads).where(eq(portalOfflineUploads.vendorId, s.vendorId)),
  ).toHaveLength(1);
});

async function setProfile(value: string | null) {
  if (value === null) {
    await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
    return;
  }
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value, updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value } });
}

const CLOSED_STATES = {
  "suspended with block_instances": {
    expected: [404, "not_found"],
    enter: async (vendorId: string) => {
      await setProfile("cloud");
      await harness.db
        .insert(vendorSuspensions)
        .values({ vendorId, reason: "legal", note: "Court order 7", blockInstances: true });
    },
    leave: async (vendorId: string) => {
      await harness.db.delete(vendorSuspensions).where(eq(vendorSuspensions.vendorId, vendorId));
      await setProfile(null);
    },
  },
  moving: {
    expected: [409, "vendor_moved"],
    enter: async (vendorId: string) => {
      await harness.db
        .update(vendors)
        .set({ status: "moving", movedToUrl: "https://licenses.example.test" })
        .where(eq(vendors.id, vendorId));
    },
    leave: async (vendorId: string) => {
      await harness.db.update(vendors).set({ status: "active", movedToUrl: null }).where(eq(vendors.id, vendorId));
    },
  },
  "deleting past the grace": {
    expected: [404, "not_found"],
    enter: async (vendorId: string) => {
      await harness.db
        .update(vendors)
        .set({ status: "deleting", deletionRequestedAt: addDays(harness.clock.now(), -31) })
        .where(eq(vendors.id, vendorId));
    },
    leave: async (vendorId: string) => {
      await harness.db
        .update(vendors)
        .set({ status: "active", deletionRequestedAt: null })
        .where(eq(vendors.id, vendorId));
    },
  },
} as const;

test("with block_instances, moving or deleting past the grace an offline upload of the portal signs nothing", async () => {
  const s = await offlineShop(harness, random);
  const who = await newBuyer(harness, s, random);
  const { license, licenseKey } = await keyedLicense(harness, s, who);
  const answers: Record<string, unknown> = {};
  for (const [state, rule] of Object.entries(CLOSED_STATES)) {
    await rule.enter(s.vendorId);
    const activation = await activationRequest(s, await newInstance(), licenseKey);
    const response = await upload(s, who, license.id, activation.token);
    const body = response.json as { code?: string; bundle?: string };
    answers[state] = [response.status, body.code, body.bundle];
    await rule.leave(s.vendorId);
    harness.clock.advance(60_000);
  }
  expect(answers).toEqual(
    Object.fromEntries(Object.entries(CLOSED_STATES).map(([state, rule]) => [state, [...rule.expected, undefined]])),
  );
  expect(await harness.db.select().from(activations).where(eq(activations.licenseId, license.id))).toEqual([]);
  const activation = await activationRequest(s, await newInstance(), licenseKey);
  expect((await upload(s, who, license.id, activation.token)).status).toBe(200);
});
