import { expect, test } from "bun:test";
import { createDb } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { contacts } from "@marquekey/db/customers";
import { emailOutbox } from "@marquekey/db/emails";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { instanceSettings } from "@marquekey/db/settings";
import { storeSettings } from "@marquekey/db/store-settings";
import { createFixtureContext, fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { makeLicense } from "@marquekey/db/testing/licenses.factory";
import { makePlan } from "@marquekey/db/testing/plans.factory";
import { makeTrialAbuseSignal } from "@marquekey/db/testing/trials.factory";
import { trialAbuseSignals, trialClaims, trials } from "@marquekey/db/trials";
import { vendors } from "@marquekey/db/vendors";
import {
  createActivationRequest,
  createDeactivationRequest,
  createRefreshRequest,
  createTrialClaim,
} from "@marquekey/format/sign";
import { addDays, numericDate, SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { mailsOf } from "../emails/testing/emails.fixtures.ts";
import { AppError } from "../infra/errors.ts";
import { eventsOf, fixtureContextOf } from "../infra/testing/fixtures.ts";
import { useHarness } from "../infra/testing.ts";
import { ownerOf } from "../prices/testing/store-pricing.fixtures.ts";
import {
  type Buyer,
  claimTrial,
  type Instance,
  keptTrialRequest,
  keyOf,
  lastLicenseKey,
  newBuyer,
  newInstance,
  openTrialShop,
  postTrialRequest,
  RETURN_URL,
  startTrial,
  type TrialShop,
  trialRequest,
} from "./testing/trials.fixtures.ts";
import { claimInstanceTrial } from "./trials.claim.ts";
import { sendTrialNotices } from "./trials.notices.ts";
import { pruneAbuseSignals } from "./trials.retention.ts";

const harness = useHarness("trials");
const random = seededRandom("trials");

interface Started {
  trialId: string;
  licenseId: string;
  endsAt: string;
  returnUrl: string | null;
}

const ghostPlanId = (id: string) => `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;

async function trialOf(id: string) {
  const [row] = await harness.db.select().from(trials).where(eq(trials.id, id));
  if (!row) {
    throw new Error(`no trial ${id}`);
  }
  return row;
}

async function licenseOf(id: string) {
  const [row] = await harness.db
    .select({ license: licenses, channel: licenseCommercial.channel })
    .from(licenses)
    .innerJoin(licenseCommercial, eq(licenseCommercial.licenseId, licenses.id))
    .where(eq(licenses.id, id));
  if (!row) {
    throw new Error(`no license ${id}`);
  }
  return row;
}

async function fromProduct(shop: TrialShop, buyer: Buyer, instance: Instance) {
  const request = await keptTrialRequest(harness, shop, instance);
  const response = await startTrial(harness, shop, buyer, {
    requestId: request.id,
    customerId: buyer.customerIds[0],
  });
  expect(response.status).toBe(201);
  return { started: response.json as Started, nonce: request.nonce, id: request.id };
}

async function activate(shop: TrialShop, instance: Instance, licenseKey: string) {
  const { token } = await createActivationRequest({
    key: keyOf(instance),
    product: shop.productId,
    mode: "test",
    credential: { licenseKey },
    epoch: 0,
    now: numericDate(harness.clock.now()),
  });
  return harness.request(null, "POST", `http://${shop.host}/v1/instance/activate`, { request: token });
}

test("a trial from the product creates the license, the activation and the claim, and the instance claims its document", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const instance = await newInstance();
  expect((await claimTrial(harness, shop, instance, "AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
  const { started, nonce } = await fromProduct(shop, buyer, instance);
  expect(started.returnUrl).toBe(RETURN_URL);
  expect(new Date(started.endsAt).getTime()).toBe(addDays(harness.clock.now(), 14).getTime());
  const trial = await trialOf(started.trialId);
  expect(trial).toMatchObject({ source: "instance", instanceJkt: instance.jkt, customerId: buyer.customerIds[0] });
  const { license, channel } = await licenseOf(started.licenseId);
  expect({ term: license.term, channel, planId: license.planId }).toEqual({
    term: "trial",
    channel: "trial",
    planId: shop.trialPlanId,
  });
  const [activation] = await harness.db.select().from(activations).where(eq(activations.licenseId, license.id));
  expect(activation).toMatchObject({ instanceJkt: instance.jkt, status: "active" });
  expect(await lastLicenseKey(harness, shop.vendorId)).toStartWith("mk_lic_test_");
  expect((await eventsOf(harness, shop.vendorId, "trial.started")).map((row) => row.data)).toMatchObject([
    { trialId: trial.id, source: "instance", instance: instance.jkt },
  ]);

  const claimed = await claimTrial(harness, shop, instance, nonce);
  expect(claimed.status).toBe(200);
  expect(claimed.json).toMatchObject({ activationId: activation?.id, bundle: expect.any(String) });
  harness.clock.advance(1000);
  expect((await claimTrial(harness, shop, instance, nonce)).status).toBe(200);
  expect(await eventsOf(harness, shop.vendorId, "trial.claimed")).toHaveLength(1);
  const [claim] = await harness.db.select().from(trialClaims).where(eq(trialClaims.trialId, trial.id));
  expect(claim?.claimedAt).not.toBeNull();

  const thief = await newInstance();
  expect((await claimTrial(harness, shop, thief, nonce)).json).toMatchObject({ code: "trial_pending" });
});

test("an instance does not claim its trial once the vendor moved or its deletion closed the instances", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const instance = await newInstance();
  const { nonce } = await fromProduct(shop, buyer, instance);
  await harness.db
    .update(vendors)
    .set({ movedAt: harness.clock.now(), movedToUrl: "https://licenses.example.test" })
    .where(eq(vendors.id, shop.vendorId));
  const moved = await claimTrial(harness, shop, instance, nonce);
  expect(moved.json).toMatchObject({ code: "vendor_moved" });
  await harness.db
    .update(vendors)
    .set({
      movedAt: null,
      movedToUrl: null,
      status: "deleting",
      deletionRequestedAt: addDays(harness.clock.now(), -90),
    })
    .where(eq(vendors.id, shop.vendorId));
  const closed = await claimTrial(harness, shop, instance, nonce);
  expect(closed.json).toMatchObject({ code: "activation_not_found" });
  expect(await eventsOf(harness, shop.vendorId, "trial.claimed")).toEqual([]);
});

test("twenty concurrent claims with a pool of ten all finish and a claim already received is refused", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const instance = await newInstance();
  const { started, nonce } = await fromProduct(shop, buyer, instance);
  const at = numericDate(harness.clock.now());
  const tokens = await Promise.all(
    Array.from({ length: 20 }, async (_, index) => {
      const created = await createTrialClaim({ key: keyOf(instance), product: shop.productId, nonce, now: at - index });
      return created.token;
    }),
  );
  const small = createDb(harness.config.DATABASE_URL, { max: 10 });
  const deps = { ...harness.deps, db: small.db };
  const claim = (token: string, index: number) =>
    claimInstanceTrial(deps, { claim: token, host: shop.host, ip: `198.51.100.${index + 1}` }).then(
      () => "ok",
      (error: unknown) => (error instanceof AppError ? error.code : String(error)),
    );
  try {
    expect(await Promise.all(tokens.map(claim))).toEqual(tokens.map(() => "ok"));
    expect(await claim(tokens[0] ?? "", 20)).toBe("replayed_request");
  } finally {
    await small.close();
  }
  expect(await eventsOf(harness, shop.vendorId, "trial.claimed")).toHaveLength(1);
  const live = await harness.db
    .select()
    .from(activations)
    .where(and(eq(activations.licenseId, started.licenseId), eq(activations.status, "active")));
  expect(live).toHaveLength(1);
}, 30_000);

test("the same request id sent twice, or a new request of the same instance before the claim, answers the same trial", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const instance = await newInstance();
  const first = await fromProduct(shop, buyer, instance);
  const again = await startTrial(harness, shop, buyer, { requestId: first.id });
  expect(again.status).toBe(200);
  expect(again.json).toMatchObject({ trialId: first.started.trialId, returnUrl: null });
  const stranger = await newBuyer(harness, shop, random);
  expect((await startTrial(harness, shop, stranger, { requestId: first.id })).json).toMatchObject({
    code: "trial_request_not_found",
  });
  const renewed = await keptTrialRequest(harness, shop, instance);
  const other = await startTrial(harness, shop, buyer, { requestId: renewed.id });
  expect([other.status, (other.json as Started).trialId]).toEqual([200, first.started.trialId]);
  expect((other.json as Started).returnUrl).toBe(RETURN_URL);
  expect((await startTrial(harness, shop, buyer, { requestId: renewed.id })).status).toBe(200);
  expect((await claimTrial(harness, shop, instance, renewed.nonce)).status).toBe(200);
  const later = await keptTrialRequest(harness, shop, instance);
  expect((await startTrial(harness, shop, buyer, { requestId: later.id })).json).toMatchObject({
    code: "trial_used",
  });
  expect(await harness.db.select().from(trials).where(eq(trials.vendorId, shop.vendorId))).toHaveLength(1);
});

test("one trial per customer, store customer, instance and key, none after a purchase, and a daily cap per address", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random, 2);
  const instance = await newInstance();
  await fromProduct(shop, buyer, instance);
  const byCustomer = await keptTrialRequest(harness, shop, await newInstance());
  expect(
    (await startTrial(harness, shop, buyer, { requestId: byCustomer.id, customerId: buyer.customerIds[0] })).json,
  ).toMatchObject({ code: "trial_used" });
  expect((await startTrial(harness, shop, buyer, { customerId: buyer.customerIds[1] })).json).toMatchObject({
    code: "trial_used",
  });
  const sameInstance = await keptTrialRequest(harness, shop, instance);
  const other = await newBuyer(harness, shop, random);
  expect((await startTrial(harness, shop, other, { requestId: sameInstance.id })).json).toMatchObject({
    code: "trial_used",
  });

  const bought = await newBuyer(harness, shop, random);
  const customer = { id: bought.customerIds[0] as string, vendorId: shop.vendorId, mode: "test", name: "Bought" };
  const plan = await makePlan(shop.ctx);
  await makeLicense(shop.ctx, { plan, customer, term: "perpetual", resellerId: null });
  expect((await startTrial(harness, shop, bought, {})).json).toMatchObject({ code: "trial_used" });

  const address = "198.51.100.200";
  for (let n = 0; n < 3; n++) {
    const fresh = await newBuyer(harness, shop, random);
    expect((await startTrial(harness, shop, fresh, {}, address)).status).toBe(201);
  }
  const capped = await newBuyer(harness, shop, random);
  const limited = await startTrial(harness, shop, capped, {}, address);
  expect([limited.status, (limited.json as { code: string }).code]).toEqual([429, "trial_rate_limited"]);
});

test("an old request, a request of another product and a store with trials off are rejected", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const old = await trialRequest(harness, shop, await newInstance(), {
    iat: numericDate(harness.clock.now()) - 31 * SECONDS.minute,
  });
  const expired = await postTrialRequest(harness, shop, { request: old.token, mode: "test" });
  expect([expired.status, (expired.json as { code: string }).code]).toEqual([422, "trial_request_expired"]);
  const foreign = await trialRequest(harness, { productId: "prod_01JB7P9K2AOTHER0000000000" }, await newInstance());
  expect((await postTrialRequest(harness, shop, { request: foreign.token, mode: "test" })).status).toBe(404);
  const loopback = await keptTrialRequest(harness, shop, await newInstance(), {
    returnUrl: "http://localhost:3000/license",
  });
  expect((await startTrial(harness, shop, buyer, { requestId: loopback.id })).status).toBe(201);

  const closed = await openTrialShop(harness, random, false);
  const visitor = await newBuyer(harness, closed, random);
  const off = await startTrial(harness, closed, visitor, {});
  expect([off.status, (off.json as { code: string }).code]).toEqual([409, "trials_disabled"]);
  const noOrigin = await harness.request(
    null,
    "POST",
    `http://${shop.host}/v1/store/${shop.slug}/trials`,
    {},
    {
      headers: { cookie: buyer.cookie },
    },
  );
  expect(noOrigin.status).toBe(403);
});

test("the store starts no trial while the vendor is moving or already moved", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const refused = async () => {
    const response = await startTrial(harness, shop, buyer, {});
    return [response.status, (response.json as { code: string }).code];
  };
  await harness.db
    .update(vendors)
    .set({ status: "moving", movedToUrl: "https://licenses.example.test" })
    .where(eq(vendors.id, shop.vendorId));
  expect(await refused()).toEqual([409, "checkout_unavailable"]);
  await harness.db
    .update(vendors)
    .set({ status: "active", movedAt: harness.clock.now() })
    .where(eq(vendors.id, shop.vendorId));
  expect(await refused()).toEqual([409, "checkout_unavailable"]);
  expect(await harness.db.select().from(trials).where(eq(trials.vendorId, shop.vendorId))).toEqual([]);
});

test("the trial is not offered while the store would refuse it: vendor suspended, deleting or moving", async () => {
  const shop = await openTrialShop(harness, random);
  const offered = async () =>
    (
      (await harness.request(null, "GET", `http://${shop.host}/v1/public/products/${shop.slug}/trial`)).json as {
        available: boolean;
      }
    ).available;
  expect(await offered()).toBe(true);
  await harness.db
    .insert(instanceSettings)
    .values({ key: "instance.profile", value: "cloud", updatedAt: harness.clock.now() })
    .onConflictDoUpdate({ target: instanceSettings.key, set: { value: "cloud" } });
  await harness.db.insert(vendorSuspensions).values({ vendorId: shop.vendorId, reason: "abuse" });
  expect(await offered()).toBe(false);
  await harness.db.delete(vendorSuspensions).where(eq(vendorSuspensions.vendorId, shop.vendorId));
  await harness.db.delete(instanceSettings).where(eq(instanceSettings.key, "instance.profile"));
  expect(await offered()).toBe(true);
  await harness.db
    .update(vendors)
    .set({ status: "deleting", deletionRequestedAt: harness.clock.now() })
    .where(eq(vendors.id, shop.vendorId));
  expect(await offered()).toBe(false);
  await harness.db
    .update(vendors)
    .set({ status: "moving", deletionRequestedAt: null, movedToUrl: "https://licenses.example.test" })
    .where(eq(vendors.id, shop.vendorId));
  expect(await offered()).toBe(false);
});

test("the key of a trial from the product only activates its instance and never works offline until converted", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const instance = await newInstance();
  const { started } = await fromProduct(shop, buyer, instance);
  const licenseKey = await lastLicenseKey(harness, shop.vendorId);
  const elsewhere = await activate(shop, await newInstance(), licenseKey);
  expect([elsewhere.status, (elsewhere.json as { code: string }).code]).toEqual([422, "trial_instance_mismatch"]);
  expect((await activate(shop, instance, licenseKey)).status).toBe(200);

  const [activation] = await harness.db.select().from(activations).where(eq(activations.licenseId, started.licenseId));
  const offlineInstance = await newInstance();
  const now = numericDate(harness.clock.now());
  const activation1 = await createActivationRequest({
    key: keyOf(offlineInstance),
    product: shop.productId,
    mode: "test",
    credential: { licenseKey },
    epoch: 0,
    now,
  });
  const refresh = await createRefreshRequest({
    key: keyOf(instance),
    product: shop.productId,
    sub: started.licenseId,
    epoch: 0,
    now,
  });
  const deactivation = await createDeactivationRequest({
    key: keyOf(instance),
    product: shop.productId,
    sub: started.licenseId,
    epoch: 0,
    now,
  });
  const credentials = [
    shop.owner,
    { ...shop.owner, credential: "api_key" as const },
    { ...shop.owner, credential: "cli" as const, modeMax: "test" as const },
  ];
  const offline = async () =>
    Promise.all(
      credentials.flatMap((principal) => [
        harness.request(principal, "POST", `/v1/licenses/${started.licenseId}/offline-activations`, {
          request: activation1.token,
        }),
        harness.request(principal, "POST", `/v1/activations/${activation?.id}/offline-refresh`, {
          request: refresh.token,
        }),
        harness.request(principal, "POST", `/v1/activations/${activation?.id}/offline-deactivations`, {
          request: deactivation.token,
        }),
      ]),
    );
  for (const response of await offline()) {
    expect([response.status, (response.json as { code: string }).code]).toEqual([409, "managed_by_trial"]);
  }

  const proPlan = shop.planId;
  const converted = await harness.request(shop.owner, "POST", `/v1/trials/${started.trialId}/convert`, {
    planId: proPlan,
    contractEndsAt: addDays(harness.clock.now(), 365).toISOString(),
  });
  expect(converted.status).toBe(200);
  const after = await licenseOf(started.licenseId);
  expect({ channel: after.channel, term: after.license.term, planId: after.license.planId }).toEqual({
    channel: "sales",
    term: "fixed",
    planId: proPlan,
  });
  const upload = await harness.request(shop.owner, "POST", `/v1/licenses/${started.licenseId}/offline-activations`, {
    request: activation1.token,
  });
  expect(upload.status).toBe(409);
  expect((upload.json as { code: string }).code).toBe("instance_limit_reached");
  expect((await activate(shop, await newInstance(), licenseKey)).json).toMatchObject({
    code: "instance_limit_reached",
  });
  expect((await eventsOf(harness, shop.vendorId, "trial.converted")).map((row) => row.data)).toMatchObject([
    { trialId: started.trialId, to: "sales" },
  ]);
});

test("converting a trial only takes a plan of its product, whatever the kind of a plan of another product", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const started = (await startTrial(harness, shop, buyer, {})).json as Started;
  const other = await harness.request(shop.owner, "POST", "/v1/products", { slug: "trials-other", name: "Other" });
  expect(other.status).toBe(201);
  const otherCtx = fixtureContextOf(harness, "trials", {
    vendorId: shop.vendorId,
    productId: (other.json as { id: string }).id,
    mode: "test",
  });
  const reseller = { kind: "reseller" as const, metadata: { reseller: { topology: "tenant" } } };
  const foreignReseller = await makePlan(otherCtx, reseller);
  const foreignArchived = await makePlan(otherCtx, { archivedAt: harness.clock.now() });
  const ownReseller = await makePlan(shop.ctx, reseller);
  const key = { ...shop.owner, credential: "api_key" as const, productIds: [shop.productId] };
  const convert = async (principal: typeof shop.owner, planId: string) => {
    const response = await harness.request(principal, "POST", `/v1/trials/${started.trialId}/convert`, {
      planId,
      contractEndsAt: addDays(harness.clock.now(), 365).toISOString(),
    });
    return [response.status, (response.json as { code: string }).code];
  };
  for (const principal of [key, shop.owner]) {
    for (const planId of [foreignReseller.id, foreignArchived.id, ghostPlanId(foreignReseller.id)]) {
      expect(await convert(principal, planId)).toEqual([422, "unknown_plan"]);
    }
    expect(await convert(principal, ownReseller.id)).toEqual([400, "invalid_request"]);
  }
  expect((await trialOf(started.trialId)).convertedAt).toBeNull();
});

test("a trial from the store has no instance: the key activates any instance up to the plan", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const response = await startTrial(harness, shop, buyer, {});
  expect(response.status).toBe(201);
  const started = response.json as Started;
  expect(started.returnUrl).toBeNull();
  expect(await trialOf(started.trialId)).toMatchObject({ source: "store", instanceJkt: null });
  expect(await harness.db.select().from(activations).where(eq(activations.licenseId, started.licenseId))).toEqual([]);
  const licenseKey = await lastLicenseKey(harness, shop.vendorId);
  expect((await activate(shop, await newInstance(), licenseKey)).status).toBe(201);
});

test("sales starts a trial for a customer, with or without an instance, with the same rules", async () => {
  const shop = await openTrialShop(harness, random);
  const customer = await harness.request(shop.owner, "POST", "/v1/customers", { name: "Initech" });
  const customerId = (customer.json as { id: string }).id;
  const instance = await newInstance();
  const created = await harness.request(shop.owner, "POST", "/v1/trials", {
    productId: shop.productId,
    customerId,
    instance: instance.jkt,
  });
  expect(created.status).toBe(201);
  const body = created.json as {
    trial: { id: string; licenseId: string; source: string; instance: string };
    licenseKey: string;
  };
  expect(body.trial).toMatchObject({ source: "sales", instance: instance.jkt });
  expect((await activate(shop, await newInstance(), body.licenseKey)).json).toMatchObject({
    code: "trial_instance_mismatch",
  });
  expect((await activate(shop, instance, body.licenseKey)).status).toBe(201);
  expect(
    (await harness.request(shop.owner, "POST", "/v1/trials", { productId: shop.productId, customerId })).json,
  ).toMatchObject({ code: "trial_used" });
  const other = await harness.request(shop.owner, "POST", "/v1/customers", { name: "Hooli" });
  const sameInstance = await harness.request(shop.owner, "POST", "/v1/trials", {
    productId: shop.productId,
    customerId: (other.json as { id: string }).id,
    instance: instance.jkt,
  });
  expect(sameInstance.json).toMatchObject({ code: "trial_used" });

  const free = await harness.request(shop.owner, "POST", "/v1/trials", {
    productId: shop.productId,
    customerId: (other.json as { id: string }).id,
  });
  expect(free.status).toBe(201);
  const freeKey = (free.json as { licenseKey: string }).licenseKey;
  expect((await activate(shop, await newInstance(), freeKey)).status).toBe(201);
  const listed = await harness.request(shop.owner, "GET", `/v1/trials?productId=${shop.productId}`);
  expect((listed.json as { data: unknown[] }).data).toHaveLength(2);
  const viewer = await harness.request(ownerOf(shop.vendorId, { role: "support" }), "POST", "/v1/trials", {
    productId: shop.productId,
    customerId,
  });
  expect(viewer.status).toBe(403);
});

test("extensions: once by the customer, by sales up to the setting, and the license follows", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const response = await startTrial(harness, shop, buyer, {});
  const started = response.json as Started;
  const extendOwn = () =>
    harness.request(null, "POST", `http://${shop.host}/v1/store/trials/${started.trialId}/extend`, undefined, {
      headers: { origin: `http://${shop.host}`, cookie: buyer.cookie },
    });
  const readOwn = (cookie: string) =>
    harness.request(null, "GET", `http://${shop.host}/v1/store/trials`, undefined, { headers: { cookie } });
  expect((await readOwn(buyer.cookie)).json).toMatchObject({
    data: [{ id: started.trialId, licenseId: started.licenseId, canExtend: true, extensionDays: 14 }],
  });
  const own = await extendOwn();
  expect(own.status).toBe(200);
  const extendedTo = addDays(new Date(started.endsAt), 14);
  expect((own.json as { endsAt: string }).endsAt).toBe(extendedTo.toISOString());
  expect((await licenseOf(started.licenseId)).license.contractEndsAt?.getTime()).toBe(extendedTo.getTime());
  expect((await extendOwn()).json).toMatchObject({ code: "trial_extension_limit" });
  expect((await readOwn(buyer.cookie)).json).toMatchObject({ data: [{ canExtend: false }] });
  const stranger = await newBuyer(harness, shop, random);
  expect((await readOwn(stranger.cookie)).json).toEqual({ data: [] });
  expect((await harness.request(null, "GET", `http://${shop.host}/v1/store/trials`)).status).toBe(401);
  const foreign = await harness.request(
    null,
    "POST",
    `http://${shop.host}/v1/store/trials/${started.trialId}/extend`,
    undefined,
    { headers: { origin: `http://${shop.host}`, cookie: stranger.cookie } },
  );
  expect(foreign.status).toBe(404);

  const bySales = (seconds: number) =>
    harness.request(shop.owner, "POST", `/v1/trials/${started.trialId}/extend`, { seconds });
  expect((await bySales(300 * SECONDS.day)).status).toBe(200);
  const over = await bySales(66 * SECONDS.day);
  expect(over.json).toMatchObject({ code: "trial_extension_limit", remaining: 65 * SECONDS.day });
  expect((await bySales(65 * SECONDS.day)).status).toBe(200);
  expect(await eventsOf(harness, shop.vendorId, "trial.extended")).toHaveLength(3);
});

test("the trial is offered when the store and the trials of the product are on", async () => {
  const shop = await openTrialShop(harness, random);
  const read = (path: string, host = shop.host) => harness.request(null, "GET", `http://${host}${path}`);
  expect((await read(`/v1/public/products/${shop.slug}/trial`)).json).toEqual({
    available: true,
    days: 14,
    url: `http://${shop.host}/test/${shop.slug}/trial`,
  });
  expect((await read(`/v1/public/products/${shop.productId}/trial?mode=test`)).json).toMatchObject({
    available: true,
  });
  expect((await read(`/v1/public/products/${shop.productId}/trial`, "localhost")).status).toBe(404);
  expect((await read(`/v1/public/products/${shop.slug}/trial?mode=live`)).status).toBe(404);
  await harness.db
    .update(storeSettings)
    .set({ trialsEnabled: false })
    .where(and(eq(storeSettings.productId, shop.productId), eq(storeSettings.mode, "test")));
  expect((await read(`/v1/public/products/${shop.slug}/trial`)).json).toEqual({
    available: false,
    days: null,
    url: null,
  });
  await harness.db
    .update(storeSettings)
    .set({ trialsEnabled: true, storeEnabled: false, trial: { days: 30 } })
    .where(and(eq(storeSettings.productId, shop.productId), eq(storeSettings.mode, "test")));
  expect((await read(`/v1/public/products/${shop.productId}/trial`)).json).toMatchObject({ available: false });
  await harness.db
    .update(storeSettings)
    .set({ storeEnabled: true })
    .where(and(eq(storeSettings.productId, shop.productId), eq(storeSettings.mode, "test")));
  expect((await read(`/v1/public/products/${shop.slug}/trial`)).json).toMatchObject({ available: true, days: 30 });
  expect((await read("/v1/public/products/nothing-here/trial")).status).toBe(404);
});

test("the notices job tells the customer before the end and when it ends, once each", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const started = (await startTrial(harness, shop, buyer, {})).json as Started;
  const mails = async () =>
    (await harness.db.select().from(emailOutbox).where(eq(emailOutbox.vendorId, shop.vendorId))).length;
  const before = await mails();
  const notices = async () => {
    await sendTrialNotices(harness.deps);
    const ending = await eventsOf(harness, shop.vendorId, "trial.ending");
    const expired = await eventsOf(harness, shop.vendorId, "trial.expired");
    return [ending.length, expired.length];
  };
  expect(await notices()).toEqual([0, 0]);
  harness.clock.advance(10 * SECONDS.day * 1000);
  expect(await notices()).toEqual([1, 0]);
  expect(await notices()).toEqual([1, 0]);
  harness.clock.advance(5 * SECONDS.day * 1000);
  expect(await notices()).toEqual([1, 1]);
  expect(await notices()).toEqual([1, 1]);
  expect(await mails()).toBe(before + 2);
  expect((await eventsOf(harness, shop.vendorId, "trial.ending")).map((row) => row.data)).toMatchObject([
    { trialId: started.trialId, days: 4 },
  ]);
  expect((await trialOf(started.trialId)).endedAt).not.toBeNull();
});

test("trial emails use the editable templates, go to the buyer only, in their language, with the buttons the switches allow", async () => {
  const shop = await openTrialShop(harness, random);
  const buyer = await newBuyer(harness, shop, random);
  const other = await newBuyer(harness, shop, random);
  await harness.db.update(contacts).set({ locale: "es" }).where(eq(contacts.email, buyer.email));
  await harness.db
    .update(storeSettings)
    .set({ checkoutEnabled: true, portalEnabled: true, contactSalesEnabled: true })
    .where(and(eq(storeSettings.productId, shop.productId), eq(storeSettings.mode, "test")));
  const [customerId] = buyer.customerIds;
  await harness.db.insert(contacts).values({
    id: fixtureId(random, "con_"),
    vendorId: shop.vendorId,
    mode: "test",
    customerId: customerId as string,
    email: "colleague@example.test",
    locale: "en",
    portalRole: "viewer",
  });
  expect(other.email).not.toBe(buyer.email);
  await startTrial(harness, shop, buyer, {});
  const started = await mailsOf(harness, shop.vendorId);
  expect(started.map((mail) => mail.to)).toEqual([buyer.email, buyer.email]);
  expect(started.some((mail) => mail.subject.includes("tu trial de"))).toBe(true);
  harness.clock.advance(10 * SECONDS.day * 1000);
  await sendTrialNotices(harness.deps);
  await sendTrialNotices(harness.deps);
  const ending = (await mailsOf(harness, shop.vendorId)).slice(2);
  expect(ending).toHaveLength(1);
  expect(ending[0]?.to).toBe(buyer.email);
  expect(ending[0]?.subject).toMatch(/termina el \d{4}-\d{2}-\d{2}/);
  expect(ending[0]?.html).toContain(">Comprar<");
  expect(ending[0]?.html).toContain(">Extender<");
  expect(ending[0]?.html).toContain(">Contactar a ventas<");
  await harness.db
    .update(storeSettings)
    .set({ contactSalesEnabled: false, portalEnabled: false })
    .where(and(eq(storeSettings.productId, shop.productId), eq(storeSettings.mode, "test")));
  harness.clock.advance(5 * SECONDS.day * 1000);
  await sendTrialNotices(harness.deps);
  const ended = (await mailsOf(harness, shop.vendorId)).slice(3);
  expect(ended).toHaveLength(1);
  expect(ended[0]?.html).toContain(">Comprar<");
  expect(ended[0]?.html).not.toContain(">Extender<");
  expect(ended[0]?.html).not.toContain(">Contactar a ventas<");
  expect(ended[0]?.html).not.toContain("Marquekey");
});

test("the retention job deletes the abuse signals of past days and keeps today's", async () => {
  const shop = await openTrialShop(harness, random);
  const ctx = createFixtureContext(harness.sql, {
    seed: "trials:signals",
    tenant: { vendorId: shop.vendorId, productId: shop.productId, mode: "test" },
  });
  const today = harness.clock.now().toISOString().slice(0, 10);
  const yesterday = addDays(harness.clock.now(), -1).toISOString().slice(0, 10);
  await makeTrialAbuseSignal(ctx, { day: yesterday });
  await makeTrialAbuseSignal(ctx, { day: today });
  expect(await pruneAbuseSignals(harness.deps)).toBe(1);
  const left = await harness.db.select().from(trialAbuseSignals).where(eq(trialAbuseSignals.vendorId, shop.vendorId));
  expect(left.map((row) => row.day)).toEqual([today]);
});
