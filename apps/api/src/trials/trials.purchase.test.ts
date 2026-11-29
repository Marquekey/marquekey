import { beforeEach, expect, test } from "bun:test";
import { activations } from "@marquekey/db/activations";
import { licenseCommercial } from "@marquekey/db/license-commercial";
import { licenses } from "@marquekey/db/licenses";
import { storeSettings } from "@marquekey/db/store-settings";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { trials } from "@marquekey/db/trials";
import { createActivationRequest } from "@marquekey/format/sign";
import { numericDate } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { eventsOf } from "../infra/testing/fixtures.ts";
import { FakeStripe } from "../infra/testing/stripe.fake.ts";
import { useHarness } from "../infra/testing.ts";
import {
  deliver,
  newBuyer,
  openShop,
  orderRow,
  placeOrder,
  StripeWorld,
} from "../stripe-events/testing/stripe-events.fixtures.ts";
import {
  claimTrial,
  keptTrialRequest,
  keyOf,
  lastLicenseKey,
  newInstance,
  startTrial,
} from "./testing/trials.fixtures.ts";

const harness = useHarness("trials_purchase");
const random = seededRandom("trials-purchase");
let stripe: FakeStripe;

beforeEach(() => {
  stripe = new FakeStripe();
  harness.deps.stripe = stripe;
});

test("buying over a trial from the product keeps the key and the activation and lifts the trial rules", async () => {
  const s = await openShop(harness, random);
  await harness.db
    .update(storeSettings)
    .set({ trialsEnabled: true })
    .where(and(eq(storeSettings.productId, s.productId), eq(storeSettings.mode, "test")));
  const plan = await harness.request(s.owner, "POST", "/v1/plans", {
    productId: s.productId,
    slug: "trial",
    name: "Trial",
    termDefault: "trial",
    maxActivations: 1,
    features: ["reports"],
  });
  expect(plan.status).toBe(201);
  const buyer = await newBuyer(harness, s, random);
  const instance = await newInstance();
  const request = await keptTrialRequest(harness, s, instance);
  const started = await startTrial(harness, s, { cookie: buyer.cookie }, { requestId: request.id });
  expect(started.status).toBe(201);
  const { licenseId, trialId } = started.json as { licenseId: string; trialId: string };
  const licenseKey = await lastLicenseKey(harness, s.vendorId);
  const claimed = await claimTrial(harness, s, instance, request.nonce);
  const activationId = (claimed.json as { activationId: string }).activationId;

  const order = await placeOrder(harness, s, buyer, {
    storePlanId: s.preset,
    interval: "P1M",
    instances: 1,
    targetLicenseId: licenseId,
  });
  const w = new StripeWorld(stripe, "trialbuy");
  const paid = await w.paySubscription(harness, order, harness.clock.now());
  const delivered = await deliver(harness, stripe, s.connectionId, {
    id: w.id("evt"),
    type: "checkout.session.completed",
    object: paid.sessionId,
  });
  expect(delivered.status).toBe(200);
  expect((await orderRow(harness, order.id)).status).toBe("paid");

  const [after] = await harness.db
    .select({ license: licenses, channel: licenseCommercial.channel })
    .from(licenses)
    .innerJoin(licenseCommercial, eq(licenseCommercial.licenseId, licenses.id))
    .where(eq(licenses.id, licenseId));
  expect({ term: after?.license.term, channel: after?.channel, planId: after?.license.planId }).toEqual({
    term: "subscription",
    channel: "store",
    planId: s.planId,
  });
  const [trial] = await harness.db.select().from(trials).where(eq(trials.id, trialId));
  expect(trial?.convertedAt).not.toBeNull();
  expect((await eventsOf(harness, s.vendorId, "trial.converted")).map((row) => row.data)).toMatchObject([
    { trialId, to: "store" },
  ]);

  const again = await createActivationRequest({
    key: keyOf(instance),
    product: s.productId,
    mode: "test",
    credential: { licenseKey },
    epoch: 0,
    now: numericDate(harness.clock.now()),
  });
  const reactivated = await harness.request(null, "POST", `http://${s.host}/v1/instance/activate`, {
    request: again.token,
  });
  expect([reactivated.status, (reactivated.json as { activationId: string }).activationId]).toEqual([
    200,
    activationId,
  ]);
  expect(await harness.db.select().from(activations).where(eq(activations.licenseId, licenseId))).toHaveLength(1);
  const offline = await harness.request(s.owner, "POST", `/v1/licenses/${licenseId}/offline-activations`, {
    request: again.token,
  });
  expect((offline.json as { code: string }).code).not.toBe("managed_by_trial");
});
