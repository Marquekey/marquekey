import { describe, expect, test } from "bun:test";
import { memoryStorage } from "./storage.ts";
import { DAY, DOCUMENT_GRACE, DOCUMENT_LIFE, LICENSE_KEY, LICENSE_SUBS, problem } from "./testing/fixtures.ts";
import { claimsOf, copyOf, failureOf, useSdkHarness } from "./testing/harness.ts";

const sdk = useSdkHarness();
const SUB = LICENSE_SUBS[LICENSE_KEY];

describe("restore and takeover (01 5.7 and 5.12, G01)", () => {
  test("markRestored raises the epoch and pauses; has and limit behave as in grace", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    await license.markRestored();
    expect([license.state, license.reason, license.has("sso"), license.limit("seats")]).toEqual([
      "paused",
      "takeover_required",
      true,
      25,
    ]);
    expect((await sdk.saved(storage)).epoch).toBe(1);
    await license.markRestored();
    expect((await sdk.saved(storage)).epoch).toBe(1);
    const restarted = await sdk.load({ storage });
    expect(restarted.state).toBe("paused");
  });

  test("paused never extends the document: past exp plus grace it is expired", async () => {
    const license = await sdk.activated();
    await license.markRestored();
    sdk.advance(DOCUMENT_LIFE + 1);
    expect(license.state).toBe("paused");
    sdk.advance(DOCUMENT_GRACE);
    expect([license.state, license.reason, license.has("sso")]).toEqual(["expired", "license_expired", false]);
  });

  test("the restored copy gets takeover_required, confirms it, and the old copy is superseded without grace", async () => {
    const original = memoryStorage();
    const old = await sdk.activated(original);
    const restored = await sdk.load({ storage: await copyOf(original) });
    await restored.markRestored();

    expect((await failureOf(() => restored.refresh())).code).toBe("takeover_required");
    expect([restored.state, restored.serverStatus, restored.serverReason]).toEqual([
      "paused",
      "active",
      "epoch_conflict",
    ]);

    await restored.confirmTakeover();
    expect([restored.state, restored.serverStatus, restored.serverReason]).toEqual(["valid", "active", null]);
    expect(sdk.server.epochOf(SUB)).toBe(1);
    expect(claimsOf(sdk.server.received("activate").at(-1)?.body)).toMatchObject({ epoch: 1, takeover: true });

    sdk.advance(60);
    await old.refresh();
    expect([old.state, old.serverStatus, old.serverReason, old.has("sso")]).toEqual([
      "unlicensed",
      "revoked",
      "superseded",
      false,
    ]);
    expect((await sdk.saved(original)).serverEpoch).toBe(1);
  });

  test("the restored copy leaves paused on its own once the vendor accepts its epoch in the panel", async () => {
    const original = memoryStorage();
    const old = await sdk.activated(original);
    const copy = await copyOf(original);
    const restored = await sdk.load({ storage: copy });
    await restored.markRestored();
    expect((await failureOf(() => restored.refresh())).code).toBe("takeover_required");

    sdk.server.acceptEpoch(SUB, 1);
    sdk.advance(60);
    await restored.refresh();
    expect([restored.state, restored.reason, restored.serverStatus, restored.serverReason]).toEqual([
      "valid",
      null,
      "active",
      null,
    ]);
    expect(sdk.server.received("activate").map((request) => claimsOf(request.body).takeover)).not.toContain(true);
    expect((await sdk.saved(copy)).paused).toBeUndefined();
    expect((await sdk.load({ storage: copy })).state).toBe("valid");

    await old.refresh();
    expect([old.state, old.serverStatus, old.serverReason]).toEqual(["unlicensed", "revoked", "superseded"]);
  });

  test("a suspended answer for the accepted epoch also leaves paused and keeps the document", async () => {
    const license = await sdk.activated();
    await license.markRestored();
    sdk.server.acceptEpoch(SUB, 1);
    sdk.server.serverStatus = "suspended";
    sdk.server.reason = "manual";
    await license.refresh();
    expect([license.state, license.serverStatus, license.has("sso")]).toEqual(["valid", "suspended", true]);
  });

  test("a paused copy stays paused while the server answers without confirming its epoch", async () => {
    const license = await sdk.activated();
    await license.markRestored();
    sdk.server.acceptEpoch(SUB, 1);
    sdk.server.serverStatus = "active";
    sdk.server.reason = "vendor_closed";
    await license.refresh();
    expect([license.state, license.reason]).toEqual(["paused", "takeover_required"]);
  });

  test("the superseded copy takes the license back with max(local, serverEpoch) + 1", async () => {
    const original = memoryStorage();
    const old = await sdk.activated(original);
    const restored = await sdk.load({ storage: await copyOf(original) });
    await restored.markRestored();
    await restored.markRestored();
    await failureOf(() => restored.refresh());
    await restored.confirmTakeover();
    await old.refresh();
    expect(old.state).toBe("unlicensed");

    await old.confirmTakeover();
    expect([old.state, old.serverStatus, old.has("sso")]).toEqual(["valid", "active", true]);
    expect(sdk.server.epochOf(SUB)).toBe(2);
    expect((await sdk.saved(original)).epoch).toBe(2);
    expect(claimsOf(sdk.server.received("activate").at(-1)?.body)).toMatchObject({ epoch: 2, takeover: true });

    sdk.advance(60);
    await restored.refresh();
    expect([restored.state, restored.serverReason]).toEqual(["unlicensed", "superseded"]);
  });

  test("confirmTakeover keeps the document when the server rejects it and propagates the code", async () => {
    const license = await sdk.activated();
    await license.markRestored();
    sdk.server.canned.set("activate", problem("takeover_rate_limited", 429, { retryAfter: 3600 }));
    expect(await failureOf(() => license.confirmTakeover())).toMatchObject({
      code: "takeover_rate_limited",
      status: 429,
    });
    expect([license.state, license.has("sso")]).toEqual(["paused", true]);
  });

  test("confirmTakeover whose answer was lost recovers with a plain activation of the same epoch", async () => {
    const license = await sdk.activated();
    await license.markRestored();
    sdk.server.lost.add("activate");
    await failureOf(() => license.confirmTakeover());
    sdk.server.lost.delete("activate");
    const epoch = sdk.server.epochOf(SUB);
    await license.confirmTakeover();
    expect([epoch, sdk.server.epochOf(SUB), license.state]).toEqual([1, 1, "valid"]);
  });

  test("activate(key, { takeover: true }) that the server rejects with epoch_conflict is takeover_required", async () => {
    const license = await sdk.activated();
    expect((await failureOf(() => license.activate(LICENSE_KEY, { takeover: true }))).code).toBe("takeover_required");
    expect(license.state).toBe("valid");
  });

  test("confirmTakeover without a stored key is invalid_license_key", async () => {
    const license = await sdk.load();
    expect((await failureOf(() => license.confirmTakeover())).code).toBe("invalid_license_key");
  });
});

describe("restored server: reactivation only on 404 activation_not_found (01 5.7 and 5.12, N1)", () => {
  test("a 404 reactivates with the stored lkh and the same epoch, once per renewAfter", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const before = (await sdk.saved(storage)).bundle;
    sdk.server.forget();
    sdk.advance(60);
    await license.refresh();
    expect(sdk.server.received("activate")).toHaveLength(2);
    expect([license.state, license.serverStatus]).toEqual(["valid", "active"]);
    expect((await sdk.saved(storage)).bundle).not.toBe(before);
    expect(sdk.server.epochOf(SUB)).toBe(0);
    expect(sdk.server.received("activate").at(-1)?.body).not.toContain(LICENSE_KEY);

    sdk.server.forget();
    sdk.advance(60);
    expect((await failureOf(() => license.refresh())).code).toBe("activation_not_found");
    expect(sdk.server.received("activate")).toHaveLength(2);
    expect(license.state).toBe("valid");
  });

  test("the reactivation throttle is stored: a restart does not retry before the next renewal", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    sdk.server.forget();
    sdk.server.licenses.clear();
    sdk.advance(60);
    expect((await failureOf(() => license.refresh())).code).toBe("invalid_license_key");
    const restarted = await sdk.load({ storage });
    sdk.advance(3_600);
    expect((await failureOf(() => restarted.refresh())).code).toBe("activation_not_found");
    expect(sdk.server.received("activate")).toHaveLength(2);
    sdk.advance(DAY);
    expect((await failureOf(() => restarted.refresh())).code).toBe("invalid_license_key");
    expect(sdk.server.received("activate")).toHaveLength(3);
    expect(restarted.state).toBe("valid");
  });

  test("a key that no longer works reports invalid_license_key and keeps the document", async () => {
    const license = await sdk.activated();
    sdk.server.forget();
    sdk.server.licenses.clear();
    sdk.advance(60);
    expect(await failureOf(() => license.refresh())).toMatchObject({ code: "invalid_license_key", status: 401 });
    expect([license.state, license.has("sso")]).toEqual(["valid", true]);
  });

  test("200 ended and 200 revoked never reactivate", async () => {
    const license = await sdk.activated();
    sdk.server.serverStatus = "ended";
    sdk.server.reason = "deactivated";
    await license.refresh();
    sdk.server.serverStatus = "revoked";
    sdk.server.reason = "revoked";
    sdk.advance(60);
    await license.refresh();
    expect(sdk.server.received("activate")).toHaveLength(1);
    expect(license.state).toBe("unlicensed");
  });
});

describe("clock_skew: one retry signed with the server time (01 5.7)", () => {
  test("activate retries once, later requests sign with the measured skew and the developer is warned once", async () => {
    sdk.server.skewSeconds = -400;
    const license = await sdk.activated();
    expect(sdk.server.received("activate")).toHaveLength(2);
    expect(license.state).toBe("valid");
    await license.refresh();
    expect(sdk.server.received("refresh")).toHaveLength(1);
    expect(sdk.warnings).toEqual([{ code: "clock_skew" }]);
  });

  test("a second clock_skew is reported to the developer and the document stays", async () => {
    const license = await sdk.activated();
    const at = new Date(sdk.now).toISOString();
    sdk.server.canned.set("refresh", problem("clock_skew", 401, { serverTime: at }));
    expect(await failureOf(() => license.refresh())).toMatchObject({ code: "clock_skew", status: 401 });
    expect(sdk.server.received("refresh")).toHaveLength(2);
    expect(license.state).toBe("valid");
  });

  test("a 401 without serverTime is not retried", async () => {
    const license = await sdk.activated();
    sdk.server.canned.set("refresh", problem("clock_skew", 401));
    await failureOf(() => license.refresh());
    expect(sdk.server.received("refresh")).toHaveLength(1);
  });
});
