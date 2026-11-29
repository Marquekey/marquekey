import { describe, expect, test } from "bun:test";
import { createMarquekey } from "./marquekey.ts";
import { memoryStorage } from "./storage.ts";
import { PRODUCT } from "./testing/fixtures.ts";
import { failureOf, useSdkHarness } from "./testing/harness.ts";
import type { LicenseStorage } from "./types.ts";

const sdk = useSdkHarness();
const marquekey = createMarquekey({ devRootAllowed: false });
const RETURN_URL = "https://panel.acme.test/license";

function optionsOf(storage: LicenseStorage, server: string | null = sdk.server.url) {
  return {
    product: PRODUCT,
    publicKey: sdk.server.publicKey,
    storage,
    autoRefresh: false,
    clock: () => sdk.now,
    ...(server === null ? {} : { server }),
  };
}

describe("trialAvailable", () => {
  test("says whether the server offers the trial of the product, and never throws", async () => {
    const storage = memoryStorage();
    expect(await marquekey.trialAvailable(optionsOf(storage))).toEqual({ available: false, days: null });
    sdk.server.trial = { available: true, days: 14 };
    expect(await marquekey.trialAvailable(optionsOf(storage))).toEqual({ available: true, days: 14 });
    expect(sdk.server.received("trial").length).toBe(2);
    expect(await marquekey.trialAvailable(optionsOf(storage, null))).toEqual({ available: false, days: null });
    sdk.server.canned.set("trial", { status: 503 });
    expect(await marquekey.trialAvailable(optionsOf(storage))).toEqual({ available: false, days: null });
  });
});

describe("trialUrl and claimTrial", () => {
  test("the instance requests a trial, the store approves it and the claim installs a valid trial license", async () => {
    const storage = memoryStorage();
    expect(await marquekey.trialUrl(optionsOf(storage), { returnUrl: RETURN_URL })).toBeNull();
    sdk.server.trial = { available: true, days: 14 };
    const url = await marquekey.trialUrl(optionsOf(storage), { returnUrl: RETURN_URL, email: "ada@acme.test" });
    expect(url).toStartWith(`${sdk.server.url}/${PRODUCT}/trial#id=`);
    expect(url?.length).toBeLessThan(2_083);
    expect(sdk.server.received("trial/requests").map((call) => JSON.parse(call.body).mode)).toEqual(["test"]);
    const pending = await failureOf(() => marquekey.claimTrial(optionsOf(storage)));
    expect(pending).toMatchObject({ code: "trial_pending", status: 404 });
    await sdk.server.approveTrial(url ?? "");
    const license = await marquekey.claimTrial(optionsOf(storage));
    expect([license.state, license.details?.term]).toEqual(["valid", { kind: "trial" }]);
    expect(license.instance.activationId).not.toBeNull();
    expect(await sdk.saved(storage)).not.toHaveProperty("trialNonce");
    await license.refresh();
    expect(license.state).toBe("valid");
    license.close();
    expect((await failureOf(() => marquekey.claimTrial(optionsOf(storage)))).code).toBe("invalid_config");
  });

  test("a claim signed by another instance is still pending", async () => {
    sdk.server.trial = { available: true, days: 14 };
    const storage = memoryStorage();
    const url = await marquekey.trialUrl(optionsOf(storage), { returnUrl: RETURN_URL });
    await sdk.server.approveTrial(url ?? "");
    const saved = await sdk.saved(storage);
    const other = memoryStorage();
    (await sdk.load({ storage: other })).close();
    const otherSaved = await sdk.saved(other);
    await other.write({ version: 9, data: JSON.stringify({ ...otherSaved, trialNonce: saved.trialNonce }) });
    expect((await failureOf(() => marquekey.claimTrial(optionsOf(other)))).code).toBe("trial_pending");
  });

  test("a trial link outside the store of the offer is a server error and keeps no nonce", async () => {
    sdk.server.trial = { available: true, days: 14 };
    sdk.server.canned.set("trial/requests", {
      status: 201,
      body: JSON.stringify({ url: "https://evil.example.test/acme/trial#id=trq_x" }),
    });
    const storage = memoryStorage();
    const failure = await failureOf(() => marquekey.trialUrl(optionsOf(storage), { returnUrl: RETURN_URL }));
    expect(failure.code).toBe("server_error");
    expect(await sdk.saved(storage)).not.toHaveProperty("trialNonce");
  });

  test("a return address that is not https or loopback is invalid_config", async () => {
    sdk.server.trial = { available: true, days: 14 };
    const run = () => marquekey.trialUrl(optionsOf(memoryStorage()), { returnUrl: "http://panel.acme.test/license" });
    expect((await failureOf(run)).code).toBe("invalid_config");
  });

  test("a request the server refuses is an error and keeps no nonce", async () => {
    sdk.server.trial = { available: true, days: 14 };
    sdk.server.canned.set("trial/requests", { status: 404, body: JSON.stringify({ code: "trials_disabled" }) });
    const storage = memoryStorage();
    const failure = await failureOf(() => marquekey.trialUrl(optionsOf(storage), { returnUrl: RETURN_URL }));
    expect(failure.status).toBe(404);
    expect(await sdk.saved(storage)).not.toHaveProperty("trialNonce");
  });
});
