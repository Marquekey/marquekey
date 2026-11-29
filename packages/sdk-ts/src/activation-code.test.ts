import { describe, expect, test } from "bun:test";
import { activationCodeHash } from "@marquekey/format/sign";
import { verifyActivationRequest } from "@marquekey/format/verify";
import { createMarquekey } from "./marquekey.ts";
import { memoryStorage } from "./storage.ts";
import { LICENSE_KEY, LICENSE_SUBS, OTHER_LICENSE_KEY, PRODUCT } from "./testing/fixtures.ts";
import { failureOf, useSdkHarness } from "./testing/harness.ts";
import type { LicenseStorage } from "./types.ts";

const sdk = useSdkHarness();
const marquekey = createMarquekey({ devRootAllowed: false });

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

describe("redeemActivationCode", () => {
  test("activates with a request that carries alc for the normalized code and never the key", async () => {
    await sdk.server.issueActivationCode("AB7K9QZX");
    const storage = memoryStorage();
    const license = await marquekey.redeemActivationCode(optionsOf(storage), " ab7k-9qzx ");
    expect([license.state, license.details?.licenseId]).toEqual(["valid", LICENSE_SUBS[LICENSE_KEY]]);
    expect(license.instance.activationId).not.toBeNull();
    const [call] = sdk.server.received("activation-links/redeem");
    const { request } = JSON.parse(call?.body ?? "{}") as { request: string };
    const verified = await verifyActivationRequest(request, {
      product: PRODUCT,
      mode: "test",
      channel: "network",
      now: Math.floor(sdk.now / 1000),
    });
    expect(verified.claims.alc).toBe(await activationCodeHash("AB7K9QZX"));
    expect(verified.claims.lkh).toBeUndefined();
    expect(call?.body).not.toContain(LICENSE_KEY);
    await license.refresh();
    expect(license.state).toBe("valid");
    license.close();
  });

  test("a code used, expired or unknown propagates activation_code_invalid with its status", async () => {
    const storage = memoryStorage();
    const unknown = await failureOf(() => marquekey.redeemActivationCode(optionsOf(storage), "ZZZZ-ZZZZ"));
    expect(unknown).toMatchObject({ code: "activation_code_invalid", status: 422 });
    await sdk.server.issueActivationCode("AB7K9QZX");
    (await marquekey.redeemActivationCode(optionsOf(storage), "AB7K-9QZX")).close();
    const used = await failureOf(() => marquekey.redeemActivationCode(optionsOf(memoryStorage()), "AB7K-9QZX"));
    expect(used).toMatchObject({ code: "activation_code_invalid", status: 422 });
  });

  test("an empty code or a missing server is invalid_config without a request", async () => {
    const empty = await failureOf(() => marquekey.redeemActivationCode(optionsOf(memoryStorage()), " - "));
    expect(empty.code).toBe("invalid_config");
    const offline = await failureOf(() => marquekey.redeemActivationCode(optionsOf(memoryStorage(), null), "AB7K9QZX"));
    expect(offline.code).toBe("invalid_config");
    expect(sdk.server.received("activation-links/redeem")).toHaveLength(0);
  });

  test("a code replaces the license of the instance and forgets the key it had", async () => {
    const storage = memoryStorage();
    (await sdk.activated(storage)).close();
    await sdk.server.issueActivationCode("AB7K9QZX", OTHER_LICENSE_KEY);
    const license = await marquekey.redeemActivationCode(optionsOf(storage), "AB7K9QZX");
    expect(license.details?.licenseId).toBe(LICENSE_SUBS[OTHER_LICENSE_KEY]);
    expect(await sdk.saved(storage)).not.toHaveProperty("lkh");
    await license.activate(LICENSE_KEY);
    expect(license.details?.licenseId).toBe(LICENSE_SUBS[LICENSE_KEY]);
    license.close();
  });
});
