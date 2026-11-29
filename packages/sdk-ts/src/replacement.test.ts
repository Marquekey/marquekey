import { describe, expect, test } from "bun:test";
import { decodeRequestQr, verifyActivationRequest, verifyDeactivationRequest } from "@marquekey/format/verify";
import { memoryStorage } from "./storage.ts";
import { DAY, LICENSE_KEY, LICENSE_SUBS, OTHER_LICENSE_KEY, PRODUCT, problem } from "./testing/fixtures.ts";
import { failureOf, useSdkHarness } from "./testing/harness.ts";

const sdk = useSdkHarness();
const OLD = LICENSE_SUBS[LICENSE_KEY];
const NEW = LICENSE_SUBS[OTHER_LICENSE_KEY];

async function verifiedFile(token: string) {
  return verifyActivationRequest(token, { product: PRODUCT, mode: "test", channel: "file", now: sdk.server.now });
}

describe("atomic replacement in activate(key) (01 5.12, G05)", () => {
  test("the new license is installed first and only then the old one is deactivated", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    await license.activate(OTHER_LICENSE_KEY);
    expect(sdk.server.calls.map((call) => [call.route, call.license ?? null])).toEqual([
      ["activate", null],
      ["activate", null],
      ["deactivate", OLD],
    ]);
    expect([sdk.server.isDeactivated(OLD), sdk.server.isDeactivated(NEW)]).toEqual([true, false]);
    expect([license.state, (await sdk.saved(storage)).pendingDeactivation]).toEqual(["valid", undefined]);
  });

  test("with the network down halfway the new one stays installed, the old one pending until the next heartbeat", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    sdk.server.dropped.add("deactivate");
    await license.activate(OTHER_LICENSE_KEY);
    expect([license.state, license.has("sso")]).toEqual(["valid", true]);
    expect((await sdk.saved(storage)).pendingDeactivation).toEqual([{ sub: OLD, src: sdk.server.url, epoch: 0 }]);
    expect(sdk.server.isDeactivated(OLD)).toBe(false);

    const restarted = await sdk.load({ storage });
    expect(restarted.state).toBe("valid");
    sdk.server.dropped.delete("deactivate");
    sdk.advance(DAY);
    const background = await sdk.load({ storage, autoRefresh: true });
    while (sdk.server.received("heartbeat").length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    background.close();
    expect(sdk.server.isDeactivated(OLD)).toBe(true);
    expect((await sdk.saved(storage)).pendingDeactivation).toBeUndefined();
    const order = sdk.server.calls.map((call) => call.route);
    expect(order.lastIndexOf("deactivate")).toBeLessThan(order.indexOf("heartbeat"));
  });

  test("A then B then A with the first deactivation lost keeps A active and deactivates B", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    sdk.server.dropped.add("deactivate");
    await license.activate(OTHER_LICENSE_KEY);
    sdk.server.dropped.delete("deactivate");
    await license.activate(LICENSE_KEY);
    expect([sdk.server.isDeactivated(OLD), sdk.server.isDeactivated(NEW)]).toEqual([false, true]);
    expect(sdk.server.received("deactivate").map((call) => call.license)).toEqual([OLD, NEW]);
    expect([license.state, (await sdk.saved(storage)).pendingDeactivation]).toEqual(["valid", undefined]);
  });

  test("if the new activation fails the old one stays intact and is not deactivated", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const before = await storage.read();
    sdk.server.canned.set("activate", problem("instance_limit_reached", 409));
    expect((await failureOf(() => license.activate(OTHER_LICENSE_KEY))).code).toBe("instance_limit_reached");
    expect(sdk.server.received("deactivate")).toHaveLength(0);
    const withoutRequests = (data: string | undefined) => {
      const { memory, ...rest } = JSON.parse(data ?? "{}") as { memory: Record<string, unknown> };
      const { recentReqs: _recentReqs, ...kept } = memory;
      return { ...rest, memory: kept };
    };
    expect(license.state).toBe("valid");
    expect(withoutRequests((await storage.read())?.data)).toEqual(withoutRequests(before?.data));
  });

  test("a refresh also retries the pending deactivation, and a 404 settles it", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    sdk.server.dropped.add("deactivate");
    await license.activate(OTHER_LICENSE_KEY);
    sdk.server.dropped.delete("deactivate");
    sdk.server.forget();
    await license.refresh();
    expect((await sdk.saved(storage)).pendingDeactivation).toBeUndefined();
    expect(sdk.server.received("deactivate").at(-1)?.license).toBe(OLD);
  });
});

describe("offline requests and installBundle (01 5.9 and 5.12; F 4.9, 4.10 and 5.5)", () => {
  test("an offline activation with the key installs the answered bundle and stores its lkh", async () => {
    const storage = memoryStorage();
    const license = await sdk.load({ storage });
    const request = await license.offlineRequest("activation", { key: LICENSE_KEY });
    expect((await verifiedFile(request)).claims).toMatchObject({ epoch: 0, takeover: false });
    expect(request).not.toContain(LICENSE_KEY);
    await license.installBundle(await sdk.server.answerOffline(request));
    expect([license.state, license.has("sso")]).toEqual(["valid", true]);
    sdk.server.forget();
    sdk.advance(60);
    await license.refresh();
    expect(sdk.server.received("activate")).toHaveLength(1);
    expect(license.state).toBe("valid");
  });

  test("qr: true builds the minimal QR request, and a deactivation QR is invalid_config", async () => {
    const license = await sdk.activated();
    license.reportUsage({ seats: 3 });
    const qr = await license.offlineRequest("activation", { qr: true });
    expect(qr.startsWith("MKQ1:")).toBe(true);
    const { claims } = await verifiedFile(await decodeRequestQr(qr));
    expect(claims.usage).toBeUndefined();
    const refresh = await license.offlineRequest("refresh", { qr: true });
    await license.installBundle(await sdk.server.answerOffline(refresh));
    expect(license.state).toBe("valid");
    expect((await failureOf(() => license.offlineRequest("deactivation", { qr: true }))).code).toBe("invalid_config");
  });

  test("an offline takeover after markRestored carries the raised epoch and leaves paused", async () => {
    const license = await sdk.activated();
    await license.markRestored();
    await failureOf(() => license.refresh());
    const request = await license.offlineRequest("activation", { takeover: true });
    expect((await verifiedFile(request)).claims).toMatchObject({ epoch: 1, takeover: true });
    await license.installBundle(await sdk.server.answerOffline(request));
    expect([license.state, license.serverStatus]).toEqual(["valid", "active"]);
  });

  test("an offline deactivation drops the document before it returns the request and keeps the identity", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const before = await sdk.saved(storage);
    const request = await license.offlineRequest("deactivation");
    expect([license.state, license.details]).toEqual(["unlicensed", null]);
    const after = await sdk.saved(storage);
    expect([after.bundle, after.lkh, after.activationId, after.serverStatus]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect([after.identity, after.epoch, (after.memory as { maxIat: number }).maxIat]).toEqual([
      before.identity,
      before.epoch,
      (before.memory as { maxIat: number }).maxIat,
    ]);
    expect((await sdk.load({ storage })).state).toBe("unlicensed");
    expect(await sdk.server.answerOffline(request)).toBe(OLD);
    expect(sdk.server.isDeactivated(OLD)).toBe(true);
  });

  test("the offline deactivation targets the current license first, then each pending one once", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    sdk.server.dropped.add("deactivate");
    await license.activate(OTHER_LICENSE_KEY);
    const options = { product: PRODUCT, channel: "file", now: sdk.server.now } as const;
    const deactivation = async () => {
      const request = await license.offlineRequest("deactivation");
      return { request, sub: (await verifyDeactivationRequest(request, options)).claims.sub };
    };
    const current = await deactivation();
    expect([current.sub, license.state]).toEqual([NEW, "unlicensed"]);
    expect((await sdk.saved(storage)).pendingDeactivation).toEqual([{ sub: OLD, src: sdk.server.url, epoch: 0 }]);
    const pending = await deactivation();
    expect(pending.sub).toBe(OLD);
    expect((await sdk.saved(storage)).pendingDeactivation).toBeUndefined();
    expect((await failureOf(() => license.offlineRequest("deactivation"))).code).toBe("invalid_config");
    expect(await sdk.server.answerOffline(current.request)).toBe(NEW);
    expect(await sdk.server.answerOffline(pending.request)).toBe(OLD);
    expect([sdk.server.isDeactivated(OLD), sdk.server.isDeactivated(NEW)]).toEqual([true, true]);
  });

  test("answerOffline rejects a replayed or unknown deactivation request", async () => {
    const license = await sdk.activated();
    const request = await license.offlineRequest("deactivation");
    await sdk.server.answerOffline(request);
    await expect(sdk.server.answerOffline(request)).rejects.toMatchObject({ code: "replayed_request" });
    const stranger = await sdk.activated();
    const unknown = await stranger.offlineRequest("deactivation");
    sdk.server.forget();
    await expect(sdk.server.answerOffline(unknown)).rejects.toThrow("activation_not_found");
  });

  test("a bundle answering a request this instance did not make is instance_mismatch with request_mismatch", async () => {
    const license = await sdk.load();
    const stranger = await sdk.load();
    const request = await stranger.offlineRequest("activation", { key: LICENSE_KEY });
    const bundle = await sdk.server.answerOffline(request);
    const error = await failureOf(() => license.installBundle(bundle));
    expect(error.code).toBe("instance_mismatch");
    const own = await license.offlineRequest("activation", { key: LICENSE_KEY });
    const answered = await sdk.server.answerOffline(own);
    const forged = await sdk.server.sign((await verifiedFile(own)).jkt, { request: "A".repeat(43) });
    expect(await failureOf(() => license.installBundle(forged))).toMatchObject({
      code: "instance_mismatch",
      cause: "request_mismatch",
    });
    await license.installBundle(answered);
    expect(license.state).toBe("valid");
  });

  test("a bundle older than the stored one is invalid_document with stale_document", async () => {
    const license = await sdk.load();
    const first = await license.offlineRequest("activation", { key: LICENSE_KEY });
    const older = await sdk.server.answerOffline(first);
    sdk.advance(60);
    const second = await license.offlineRequest("activation", { key: LICENSE_KEY });
    await license.installBundle(await sdk.server.answerOffline(second));
    expect(await failureOf(() => license.installBundle(older))).toMatchObject({
      code: "invalid_document",
      cause: "stale_document",
    });
  });

  test("installing consumes the request: the same file again is a no-op and another answer to it is request_mismatch", async () => {
    const license = await sdk.load();
    const request = await license.offlineRequest("activation", { key: LICENSE_KEY });
    const answered = await sdk.server.answerOffline(request);
    sdk.advance(60);
    const again = await sdk.server.answerOffline(request);
    await license.installBundle(answered);
    await license.installBundle(answered);
    expect(license.state).toBe("valid");
    expect(await failureOf(() => license.installBundle(again))).toMatchObject({
      code: "instance_mismatch",
      cause: "request_mismatch",
    });
  });

  test("only the last eight requests are remembered", async () => {
    const storage = memoryStorage();
    const license = await sdk.load({ storage });
    const first = await license.offlineRequest("activation", { key: LICENSE_KEY });
    for (let index = 0; index < 8; index += 1) {
      await license.offlineRequest("activation", { key: LICENSE_KEY });
    }
    const saved = await sdk.saved(storage);
    expect((saved.memory as { recentReqs: string[] }).recentReqs).toHaveLength(8);
    expect(Object.keys(saved.requestKeys as object)).toHaveLength(8);
    const late = await sdk.server.answerOffline(first);
    expect((await failureOf(() => license.installBundle(late))).code).toBe("instance_mismatch");
  });

  test("a bundle from a file keeps the stored lkh when there was no document", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const { lkh } = await sdk.saved(storage);
    sdk.server.serverStatus = "revoked";
    await license.refresh();
    expect(license.state).toBe("unlicensed");
    const { jkt } = await verifiedFile(await license.offlineRequest("activation"));
    sdk.server.serverStatus = "active";
    await license.installBundle(await sdk.server.sign(jkt));
    expect([license.state, (await sdk.saved(storage)).lkh]).toEqual(["valid", lkh]);
  });

  test("an offline activation without a key or a stored lkh is invalid_license_key", async () => {
    const license = await sdk.load();
    expect((await failureOf(() => license.offlineRequest("activation"))).code).toBe("invalid_license_key");
    expect((await failureOf(() => license.offlineRequest("refresh"))).code).toBe("invalid_config");
  });
});

describe("borrow and release without a license (07 5.8)", () => {
  test("borrow needs a license and whole positive seconds, and release has nothing to give back", async () => {
    const license = await sdk.load();
    expect((await failureOf(() => license.borrow(3600))).code).toBe("invalid_license_key");
    expect((await failureOf(() => license.borrow(0))).code).toBe("invalid_config");
    expect((await failureOf(() => license.borrow(1.5))).code).toBe("invalid_config");
    await license.release();
    expect(license.state).toBe("unlicensed");
  });
});

describe("the floating seat of the testing server (07 5.8)", () => {
  test("deactivating, offline or online, and forget() give the seat back", async () => {
    sdk.server.pool = 1;
    const first = await sdk.activated(memoryStorage());
    expect((await failureOf(() => sdk.activated(memoryStorage()))).code).toBe("pool_exhausted");
    await first.deactivate();
    const second = await sdk.activated(memoryStorage());
    const token = await second.offlineRequest("deactivation");
    await sdk.server.answerOffline(token);
    const third = await sdk.activated(memoryStorage());
    expect(third.state).toBe("valid");
    sdk.server.forget();
    expect((await sdk.activated(memoryStorage())).state).toBe("valid");
  });
});
