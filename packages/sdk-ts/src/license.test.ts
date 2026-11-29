import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodePublicKey, parseCompactJws } from "@marquekey/format/sign";
import { FeatureNotLicensedError, InvalidDocumentError, MarquekeyError } from "./errors.ts";
import { createMarquekey } from "./marquekey.ts";
import { fileStorage, memoryStorage } from "./storage.ts";
import { DAY, DOCUMENT_GRACE, DOCUMENT_LIFE, ISSUER_SUBS, LICENSE_KEY, PRODUCT, problem } from "./testing/fixtures.ts";
import { failureOf, useSdkHarness } from "./testing/harness.ts";
import type { LicenseStorage, LoadOptions } from "./types.ts";

const sdk = useSdkHarness();
const { load, activated, advance } = sdk;
const marquekey = createMarquekey({ devRootAllowed: false });

async function randomPublicKey(mode: "test" | "live" | "dev"): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return encodePublicKey(mode, new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
}

describe("load and activate (01 5.12)", () => {
  test("without a document the license is unlicensed and the identity is stored once", async () => {
    const storage = memoryStorage();
    const license = await load({ storage });
    expect(license.state).toBe("unlicensed");
    expect(license.has("sso")).toBe(false);
    expect(license.limit("seats")).toBe(0);
    const first = await storage.read();
    await load({ storage });
    expect(await storage.read()).toEqual(first);
    expect(sdk.server.calls).toEqual([]);
  });

  test("activate stores a verified document with features, limits and metadata", async () => {
    const license = await activated();
    expect(license.state).toBe("valid");
    expect(license.reason).toBeNull();
    expect(license.serverStatus).toBe("active");
    expect(license.has("sso")).toBe(true);
    expect(license.has("reports")).toBe(false);
    expect(license.limit("seats")).toBe(25);
    expect(license.limit("servers")).toBe(Number.POSITIVE_INFINITY);
    expect(license.metadata).toEqual({ regions: ["us", "eu"] });
    expect(() => license.require("sso")).not.toThrow();
  });

  test("a restart with the same storage is valid without the network and keeps the identity", async () => {
    const storage = memoryStorage();
    await activated(storage);
    await sdk.server.close();
    const restarted = await load({ storage });
    expect(restarted.state).toBe("valid");
    await restarted.activate(LICENSE_KEY);
    expect(sdk.server.received("activate")).toHaveLength(1);
  });

  test("require throws FeatureNotLicensedError with the upgrade link", async () => {
    const license = await activated(memoryStorage(), { upgradeUrl: "https://acme.test/pricing" });
    const error = (() => {
      try {
        license.require("reports");
      } catch (thrown) {
        return thrown;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(FeatureNotLicensedError);
    expect(error).toBeInstanceOf(MarquekeyError);
    expect(error).toMatchObject({
      code: "feature_not_licensed",
      feature: "reports",
      upgradeUrl: "https://acme.test/pricing",
    });
  });

  test("API rejections propagate their code, status and next step", async () => {
    const license = await load();
    const wrongKey = await failureOf(() => license.activate("mk_lic_test_wrong"));
    expect(wrongKey).toMatchObject({ code: "invalid_license_key", status: 401, nextStep: "invalid_license_key next" });
    sdk.server.canned.set("activate", problem("license_suspended", 409));
    expect(await failureOf(() => license.activate(LICENSE_KEY))).toMatchObject({
      code: "license_suspended",
      status: 409,
    });
    sdk.server.canned.set("activate", problem("mode_mismatch", 422));
    expect(await failureOf(() => license.activate(LICENSE_KEY))).toMatchObject({ code: "mode_mismatch", status: 422 });
    expect(license.state).toBe("unlicensed");
  });

  test("a test document read with a live public key is mode_mismatch and stays stored", async () => {
    const storage = memoryStorage();
    await activated(storage);
    const live = await load({ storage, publicKey: await randomPublicKey("live") });
    expect([live.state, live.reason, live.has("sso")]).toEqual(["unlicensed", "mode_mismatch", false]);
    const otherRoot = await load({ storage, publicKey: await randomPublicKey("test") });
    expect([otherRoot.state, otherRoot.reason]).toEqual(["unlicensed", "invalid_document"]);
    expect((await load({ storage })).state).toBe("valid");
  });

  test("a bundle from the server that does not verify is rejected with its cause", async () => {
    const license = await load({ publicKey: await randomPublicKey("test") });
    const error = await failureOf(() => license.activate(LICENSE_KEY));
    expect(error).toBeInstanceOf(InvalidDocumentError);
    expect(error).toMatchObject({ code: "invalid_document", cause: "unknown_root" });
    expect(license.state).toBe("unlicensed");
  });

  test("activate without a server is invalid_config", async () => {
    const license = await load({ server: undefined });
    expect(await failureOf(() => license.activate(LICENSE_KEY))).toMatchObject({ code: "invalid_config" });
  });

  test("an empty or blank key is invalid_license_key without a request", async () => {
    const license = await load();
    for (const key of ["", "   "]) {
      const error = await failureOf(() => license.activate(key));
      expect(error).toBeInstanceOf(MarquekeyError);
      expect(error).toMatchObject({ code: "invalid_license_key" });
    }
    expect(sdk.server.received("activate")).toHaveLength(0);
    expect(license.state).toBe("unlicensed");
  });
});

describe("states follow the injected clock without the network (01 5.12 and 9)", () => {
  test("valid until exp, grace until exp plus grace, then expired; the server stays down", async () => {
    const license = await activated();
    await sdk.server.close();
    advance(DOCUMENT_LIFE - 1);
    expect(license.state).toBe("valid");
    advance(1);
    expect(license.state).toBe("grace");
    expect(license.has("sso")).toBe(true);
    expect(license.limit("seats")).toBe(25);
    expect((await failureOf(() => license.refresh())).code).toBe("network_error");
    expect(license.state).toBe("grace");
    advance(DOCUMENT_GRACE);
    expect(license.state).toBe("expired");
    expect(license.reason).toBe("license_expired");
    expect(license.has("sso")).toBe(false);
    expect(license.limit("seats")).toBe(0);
  });

  test("a clock moved back more than a day is clock_rollback and recovers with the clock", async () => {
    const license = await activated();
    advance(-(DAY + 301));
    expect(license.state).toBe("expired");
    expect(license.reason).toBe("clock_rollback");
    advance(2);
    expect(license.state).toBe("valid");
  });
});

function oversizedRevoked(): string {
  const at = new Date(sdk.now).toISOString();
  const revoked = { serverStatus: "revoked", reason: "revoked", changed: false, renewAfter: at, serverTime: at };
  return JSON.stringify({ ...revoked, padding: "x".repeat(524_288) });
}

describe("offline first: only 200 revoked drops the document (01 5.12)", () => {
  const failures: [string, () => void][] = [
    ["500", () => sdk.server.canned.set("refresh", { status: 500, body: "boom" })],
    ["503 issuer_unavailable", () => sdk.server.canned.set("refresh", problem("issuer_unavailable", 503))],
    ["429", () => sdk.server.canned.set("refresh", problem("rate_limited", 429))],
    ["401 clock_skew", () => sdk.server.canned.set("refresh", problem("clock_skew", 401))],
    [
      "404 activation_not_found with a failed reactivation",
      () => {
        sdk.server.canned.set("refresh", problem("activation_not_found", 404));
        sdk.server.canned.set("activate", problem("issuer_unavailable", 503));
      },
    ],
    ["a redirect", () => sdk.server.canned.set("refresh", { status: 302, headers: { location: "https://evil.test" } })],
    [
      "a revoked response over 512 KiB",
      () => sdk.server.canned.set("refresh", { status: 200, body: oversizedRevoked() }),
    ],
    ["a malformed 200", () => sdk.server.canned.set("refresh", { status: 200, body: "{}" })],
  ];
  for (const [name, arrange] of failures) {
    test(`${name} keeps the document and the state`, async () => {
      const storage = memoryStorage();
      const license = await activated(storage);
      const before = await sdk.saved(storage);
      arrange();
      await failureOf(() => license.refresh());
      expect(license.state).toBe("valid");
      expect(license.serverStatus).toBe("active");
      expect(license.has("sso")).toBe(true);
      expect((await sdk.saved(storage)).bundle).toBe(before.bundle);
    });
  }

  test("5xx and 429 keep the reported usage for the next call", async () => {
    const license = await activated();
    license.reportUsage({ seats: 7 });
    sdk.server.canned.set("refresh", { status: 503 });
    await failureOf(() => license.refresh());
    sdk.server.canned.delete("refresh");
    advance(60);
    await license.refresh();
    expect(JSON.parse(sdk.server.received("refresh").at(-1)?.body ?? "{}")).toEqual({ usage: { seats: 7 } });
  });

  test("suspended and ended keep the document and expose serverStatus and serverReason", async () => {
    const license = await activated();
    sdk.server.serverStatus = "suspended";
    sdk.server.reason = "dunning";
    await license.refresh();
    expect(license.state).toBe("valid");
    expect([license.serverStatus, license.serverReason]).toEqual(["suspended", "dunning"]);
    sdk.server.serverStatus = "ended";
    sdk.server.reason = "deactivated";
    await license.refresh();
    expect(license.state).toBe("valid");
    expect([license.serverStatus, license.serverReason]).toEqual(["ended", "deactivated"]);
    await license.activate(LICENSE_KEY);
    expect(sdk.server.received("activate")).toHaveLength(1);
    await license.activate(LICENSE_KEY, { force: true });
    expect(sdk.server.received("activate")).toHaveLength(2);
    expect([license.state, license.serverStatus, license.serverReason]).toEqual(["valid", "active", null]);
  });

  test("200 revoked drops the document and the license is unlicensed", async () => {
    const storage = memoryStorage();
    const license = await activated(storage);
    const changes: string[] = [];
    license.onChange((next) => changes.push(next.state));
    sdk.server.serverStatus = "revoked";
    sdk.server.reason = "revoked";
    await license.refresh();
    expect(license.state).toBe("unlicensed");
    expect([license.serverStatus, license.serverReason]).toEqual(["revoked", "revoked"]);
    expect(license.has("sso")).toBe(false);
    const restarted = await load({ storage });
    expect(restarted.state).toBe("unlicensed");
    expect(restarted.serverStatus).toBe("revoked");
    await Promise.resolve();
    expect(changes).toEqual(["unlicensed"]);
  });

  test("refresh installs a newer document and notifies onChange", async () => {
    const license = await activated();
    const seen: unknown[] = [];
    license.onChange((next) => seen.push(next.state));
    advance(DAY);
    sdk.server.changed = true;
    await license.refresh();
    advance(DOCUMENT_LIFE - DAY);
    expect(license.state).toBe("valid");
    await Promise.resolve();
    expect(seen).toEqual(["valid"]);
  });
});

describe("counters from the server and the app stay within the stored grammar (Q-QP3-format-sdk-ts-010, Q-QP3-sdk-go-003)", () => {
  test("a renewAfter before 1970 on refresh and on activation is server_error and the next load stays valid", async () => {
    const storage = memoryStorage();
    const license = await activated(storage);
    sdk.server.renewAfterSeconds = -(sdk.server.now + DAY);
    expect((await failureOf(() => license.refresh())).code).toBe("server_error");
    expect(license.state).toBe("valid");
    expect((await load({ storage })).state).toBe("valid");
    expect((await failureOf(() => license.activate(LICENSE_KEY, { force: true }))).code).toBe("server_error");
    expect(license.state).toBe("valid");
    expect((await load({ storage })).state).toBe("valid");
    expect((await sdk.saved(storage)).renewAfter).toBeGreaterThanOrEqual(0);
  });

  test("a serverTime before 1970 on a 200 is server_error", async () => {
    const storage = memoryStorage();
    const license = await activated(storage);
    const at = "1969-12-31T23:59:59Z";
    const renewAfter = new Date((sdk.server.now + DAY) * 1000).toISOString();
    sdk.server.canned.set("refresh", {
      status: 200,
      body: JSON.stringify({ serverStatus: "active", changed: false, renewAfter, serverTime: at }),
    });
    expect((await failureOf(() => license.refresh())).code).toBe("server_error");
    expect((await load({ storage })).state).toBe("valid");
  });

  test("usage outside the limit grammar or past 32 keys is dropped and offline requests keep working", async () => {
    const license = await activated();
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`k${index}`, index]));
    license.reportUsage({ Seats: 3, "": 1, ["a".repeat(129)]: 1, seats: 2, ...many } as Record<string, number>);
    expect(typeof (await license.offlineRequest("refresh"))).toBe("string");
    await license.refresh();
    const usage = JSON.parse(sdk.server.received("refresh").at(-1)?.body ?? "{}").usage as Record<string, number>;
    expect(Object.keys(usage)).toHaveLength(32);
    expect(usage.seats).toBe(2);
    expect(usage).not.toHaveProperty("Seats");
  });

  test("a kept usage merged with new counters stays within 32 keys", async () => {
    const license = await activated();
    license.reportUsage(Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`old${index}`, index])));
    sdk.server.canned.set("refresh", { status: 503 });
    await failureOf(() => license.refresh());
    sdk.server.canned.delete("refresh");
    license.reportUsage({ old0: 9, fresh: 1 });
    advance(60);
    await license.refresh();
    const usage = JSON.parse(sdk.server.received("refresh").at(-1)?.body ?? "{}").usage as Record<string, number>;
    expect(Object.keys(usage)).toHaveLength(32);
    expect(usage.old0).toBe(9);
  });
});

describe("revocations (F 4.7 and 5.2; 01 5.12)", () => {
  async function restartedInBackground(storage: LicenseStorage) {
    advance(DAY);
    const license = await load({ storage, autoRefresh: true });
    const changed = new Promise((resolve) => license.onChange(resolve));
    return { license, changed };
  }

  test("a revocation in the refresh response without a new bundle leaves the document expired without entitlements", async () => {
    const license = await activated();
    await sdk.server.revoke([ISSUER_SUBS[0] as string], 2);
    await license.refresh();
    expect(license.state).toBe("expired");
    expect(license.reason).toBe("revoked_issuer");
    expect(license.has("sso")).toBe(false);
  });

  test("with autoRefresh off, refresh reads the list once per renewAfter even when the check-in fails", async () => {
    const license = await activated();
    sdk.server.canned.set("revocations", { status: 204 });
    sdk.server.canned.set("refresh", { status: 503 });
    await failureOf(() => license.refresh());
    await failureOf(() => license.refresh());
    expect(sdk.server.received("revocations")).toHaveLength(1);
    advance(DAY);
    await failureOf(() => license.refresh());
    expect(sdk.server.received("revocations")).toHaveLength(2);
  });

  test("the background check reads the list from the configured server and refreshes before applying it", async () => {
    const storage = memoryStorage();
    await activated(storage);
    await sdk.server.signer.rotateIssuer(ISSUER_SUBS[1] as string);
    sdk.server.canned.set("revocations", { status: 200, body: await sdk.server.revoke([ISSUER_SUBS[0] as string], 2) });
    sdk.server.revocation = null;
    sdk.server.changed = true;
    const { license, changed } = await restartedInBackground(storage);
    await changed;
    const order = sdk.server.calls.map((call) => call.route);
    expect(order.indexOf("revocations")).toBeLessThan(order.indexOf("refresh"));
    expect(license.state).toBe("valid");
    expect(license.has("sso")).toBe(true);
  });

  test("a manual refresh that already refreshed for a revoked issuer checks in once", async () => {
    const license = await activated();
    await sdk.server.signer.rotateIssuer(ISSUER_SUBS[1] as string);
    sdk.server.canned.set("revocations", { status: 200, body: await sdk.server.revoke([ISSUER_SUBS[0] as string], 2) });
    sdk.server.revocation = null;
    sdk.server.changed = true;
    await license.refresh();
    expect(sdk.server.received("refresh")).toHaveLength(1);
    expect([license.state, license.has("sso")]).toEqual(["valid", true]);
  });

  for (const [name, reply, code] of [
    ["a rejection", problem("license_suspended", 409), "license_suspended"],
    ["a transient failure", problem("issuer_unavailable", 503), "issuer_unavailable"],
  ] as const) {
    test(`a manual refresh whose check-in for a revoked issuer gets ${name} surfaces it without a second one`, async () => {
      const license = await activated();
      sdk.server.canned.set("revocations", {
        status: 200,
        body: await sdk.server.revoke([ISSUER_SUBS[0] as string], 2),
      });
      sdk.server.canned.set("refresh", reply);
      expect((await failureOf(() => license.refresh())).code).toBe(code);
      expect(sdk.server.received("refresh")).toHaveLength(1);
      expect(license.reason).toBe("revoked_issuer");
    });
  }

  test("when the refresh fails the list is applied anyway", async () => {
    const storage = memoryStorage();
    await activated(storage);
    sdk.server.canned.set("revocations", { status: 200, body: await sdk.server.revoke([ISSUER_SUBS[0] as string], 2) });
    sdk.server.canned.set("refresh", { status: 503 });
    sdk.server.canned.set("heartbeat", { status: 503 });
    const { license, changed } = await restartedInBackground(storage);
    await changed;
    expect(sdk.server.received("refresh")).toHaveLength(1);
    expect(license.state).toBe("expired");
    expect(license.reason).toBe("revoked_issuer");
  });

  test("the background heartbeat carries the reported usage and refreshes only when changed", async () => {
    const storage = memoryStorage();
    await activated(storage);
    sdk.server.canned.set("refresh", { status: 503 });
    const { license } = await restartedInBackground(storage);
    license.reportUsage({ seats: 3, servers: -1 });
    while (sdk.server.received("heartbeat").length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(JSON.parse(sdk.server.received("heartbeat")[0]?.body ?? "{}")).toEqual({ usage: { seats: 3 } });
    expect(sdk.server.received("refresh")).toHaveLength(0);
  });

  test("the configured product version travels in activation, refresh and heartbeat (07 5.5)", async () => {
    const storage = memoryStorage();
    const license = await activated(storage, { version: "2.4.0" });
    const [activation] = sdk.server.received("activate");
    const { request } = JSON.parse(activation?.body ?? "{}") as { request: string };
    expect(parseCompactJws(request, "activation-request+jwt").payload.version).toBe("2.4.0");
    await license.refresh();
    expect(JSON.parse(sdk.server.received("refresh")[0]?.body ?? "{}")).toEqual({ version: "2.4.0" });
    license.close();
    sdk.server.canned.set("refresh", { status: 503 });
    advance(DAY);
    const restarted = await load({ storage, autoRefresh: true, version: "2.4.0" });
    while (sdk.server.received("heartbeat").length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    restarted.close();
    expect(JSON.parse(sdk.server.received("heartbeat")[0]?.body ?? "{}")).toEqual({ version: "2.4.0", usage: {} });
  });

  test("without a version the calls carry none, and an empty one is the same as none", async () => {
    const license = await activated(memoryStorage(), { version: "" });
    const { request } = JSON.parse(sdk.server.received("activate")[0]?.body ?? "{}") as { request: string };
    expect(parseCompactJws(request, "activation-request+jwt").payload).not.toHaveProperty("version");
    await license.refresh();
    expect(JSON.parse(sdk.server.received("refresh")[0]?.body ?? "{}")).toEqual({});
  });

  test("an offline request file carries the version", async () => {
    const license = await activated(memoryStorage(), { version: "2.4.0" });
    const file = await license.offlineRequest("refresh");
    expect(parseCompactJws(file, "refresh-request+jwt").payload.version).toBe("2.4.0");
  });
});

describe("configuration and storage (01 5.12)", () => {
  test("invalid options are invalid_config naming the field", async () => {
    const cases: [Partial<LoadOptions>, string][] = [
      [{ product: "" }, "product"],
      [{ publicKey: ["", "mk_pub_test_nope"] }, "publicKey"],
      [{ publicKey: "mk_pub_live_nope" }, "publicKey"],
      [{ publicKey: [sdk.server.publicKey, await randomPublicKey("live")] }, "publicKey"],
      [{ publicKey: await randomPublicKey("dev") }, "publicKey"],
      [{ server: "http://licenses.acme.test" }, "server"],
      [{ server: "https://acme.test/v1/instance/x" }, "server"],
      [{ storage: {} as LicenseStorage }, "storage"],
      [{ version: "v".repeat(65) }, "version"],
      [{ version: "2.0.0\n" }, "version"],
      [{ revokedIssuers: ["ISS_bad"] }, "revokedIssuers"],
      [{ revokedIssuers: ["iss_01JB7P9K2A"] }, "revokedIssuers"],
    ];
    for (const [options, field] of cases) {
      const error = await failureOf(() => load(options));
      expect({ field, code: error.code, message: error.message.includes(field) }).toEqual({
        field,
        code: "invalid_config",
        message: true,
      });
    }
    expect(sdk.server.calls).toHaveLength(0);
  });

  test("an empty publicKey loads unlicensed and the operations that need a root are invalid_config", async () => {
    const storage = memoryStorage();
    await activated(storage);
    const calls = sdk.server.calls.length;
    for (const publicKey of ["", [], ["", ""]]) {
      const license = await load({ storage, publicKey });
      const options = { product: PRODUCT, publicKey, server: sdk.server.url, storage: memoryStorage() };
      expect([license.state, license.reason, license.has("sso")]).toEqual(["unlicensed", null, false]);
      const operations = [
        () => license.activate(LICENSE_KEY),
        () => license.confirmTakeover(),
        () => license.offlineRequest("activation", { key: LICENSE_KEY }),
        () => license.installBundle("mkb1~not-a-bundle"),
        () => marquekey.claimTrial(options),
        () => marquekey.redeemActivationCode(options, "ABCD-EFGH"),
      ];
      for (const operation of operations) {
        const error = await failureOf(operation);
        expect([error.code, error.message.includes("publicKey")]).toEqual(["invalid_config", true]);
      }
      expect(await marquekey.trialAvailable(options)).toEqual({ available: false, days: null });
      await license.refresh();
      expect(license.state).toBe("unlicensed");
    }
    expect(sdk.server.calls.length).toBe(calls);
    expect((await load({ storage })).state).toBe("valid");
  });

  test("devPublicKey is ignored with dev_root_ignored in the default build", async () => {
    const license = await load({ devPublicKey: await randomPublicKey("dev") });
    expect(license.state).toBe("unlicensed");
    expect(sdk.warnings).toEqual([{ code: "dev_root_ignored" }]);
  });

  test("without onWarning the warnings go to console.warn", async () => {
    const original = console.warn;
    const printed: string[] = [];
    console.warn = (message: unknown) => printed.push(String(message));
    try {
      await load({ devPublicKey: await randomPublicKey("dev"), onWarning: undefined });
    } finally {
      console.warn = original;
    }
    expect(printed).toEqual(["marquekey: dev_root_ignored"]);
  });

  test("close stops the background work and the listeners", async () => {
    const storage = memoryStorage();
    await activated(storage);
    advance(DAY);
    const license = await load({ storage, autoRefresh: true });
    let calls = 0;
    license.onChange(() => {
      calls += 1;
    });
    license.close();
    sdk.server.serverStatus = "revoked";
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sdk.server.received("heartbeat")).toHaveLength(0);
    await license.refresh();
    await Promise.resolve();
    expect([license.state, calls]).toEqual(["unlicensed", 0]);
  });

  test("fileStorage without a file system is invalid_config", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "process");
    Object.defineProperty(globalThis, "process", { value: undefined, configurable: true, writable: true });
    try {
      const storage = fileStorage(".marquekey");
      expect((await failureOf(() => storage.read())).code).toBe("invalid_config");
    } finally {
      Object.defineProperty(globalThis, "process", descriptor as PropertyDescriptor);
    }
  });

  test("a stored server that is not a valid URL fails load", async () => {
    const storage = memoryStorage();
    await load({ storage });
    const saved = JSON.parse((await storage.read())?.data ?? "{}");
    await storage.write({ version: 5, data: JSON.stringify({ ...saved, server: "http://evil.test" }) });
    expect((await failureOf(() => load({ storage }))).code).toBe("invalid_config");
  });

  test("an older bundle with more entitlements swapped into the storage is stale_document on load", async () => {
    const storage = memoryStorage();
    await activated(storage);
    const saved = JSON.parse((await storage.read())?.data ?? "{}") as { bundle: string };
    const leaf = saved.bundle.split("~")[2] ?? "";
    const { cnf } = JSON.parse(Buffer.from(leaf.split(".")[1] ?? "", "base64url").toString("utf8")) as {
      cnf: { jkt: string };
    };
    advance(-DAY);
    const older = await sdk.server.sign(cnf.jkt, { features: ["sso", "audit", "reports"], limits: { seats: 500 } });
    advance(DAY);
    await storage.write({ version: 7, data: JSON.stringify({ ...saved, bundle: older }) });
    const swapped = await load({ storage });
    expect([swapped.state, swapped.reason, swapped.has("reports")]).toEqual(["unlicensed", "invalid_document", false]);
  });

  test("a document of another instance is unlicensed with instance_mismatch and stays stored", async () => {
    const storage = memoryStorage();
    await activated(storage);
    const stolen = JSON.parse((await storage.read())?.data ?? "{}") as Record<string, unknown>;
    const other = memoryStorage();
    await load({ storage: other });
    const fresh = JSON.parse((await other.read())?.data ?? "{}") as Record<string, unknown>;
    await other.write({ version: 9, data: JSON.stringify({ ...stolen, identity: fresh.identity }) });
    const copy = await load({ storage: other });
    expect([copy.state, copy.reason]).toEqual(["unlicensed", "instance_mismatch"]);
    expect(JSON.parse((await other.read())?.data ?? "{}").bundle).toBe(stolen.bundle);
  });

  test("a relative storage directory is resolved once, so a later chdir keeps the same file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marquekey-sdk-"));
    const original = process.cwd();
    try {
      process.chdir(dir);
      const storage = fileStorage("relative");
      process.chdir(original);
      await activated(storage);
      expect((await stat(join(dir, "relative", "license.json"))).isFile()).toBe(true);
    } finally {
      process.chdir(original);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("file storage keeps the state in a 0600 file and an unreadable file fails load", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marquekey-sdk-"));
    try {
      await activated(fileStorage(join(dir, "nested")));
      const path = join(dir, "nested", "license.json");
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await load({ storage: fileStorage(join(dir, "nested")) })).state).toBe("valid");
      expect(JSON.parse(await readFile(path, "utf8"))).toHaveProperty("version");
      await writeFile(path, "{not json");
      expect((await failureOf(() => load({ storage: fileStorage(join(dir, "nested")) }))).code).toBe("invalid_config");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a failed rename removes the temporary file and keeps the error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marquekey-sdk-"));
    try {
      await mkdir(join(dir, "license.json"));
      await expect(fileStorage(dir).write({ version: 1, data: "{}" })).rejects.toBeDefined();
      expect(await readdir(dir)).toEqual(["license.json"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a storage of another product fails load instead of mixing licenses", async () => {
    const storage = memoryStorage();
    await load({ storage });
    expect((await failureOf(() => load({ storage, product: "prod_other" }))).code).toBe("invalid_config");
  });

  test("two products live in the same process with their own storage", async () => {
    const first = await activated();
    const second = await load({ product: "prod_other", storage: memoryStorage() });
    expect([first.state, second.state]).toEqual(["valid", "unlicensed"]);
  });

  test("deactivate tells the server, drops the document and keeps the identity", async () => {
    const storage = memoryStorage();
    const license = await activated(storage);
    const identity = JSON.parse((await storage.read())?.data ?? "{}").identity;
    await license.deactivate();
    expect(sdk.server.received("deactivate")).toHaveLength(1);
    expect(license.state).toBe("unlicensed");
    const saved = JSON.parse((await storage.read())?.data ?? "{}");
    expect([saved.bundle, saved.identity]).toEqual([undefined, identity]);
  });

  test("the license object never serializes the instance key", async () => {
    const license = await activated();
    expect(JSON.stringify(license)).toBe("{}");
  });
});
