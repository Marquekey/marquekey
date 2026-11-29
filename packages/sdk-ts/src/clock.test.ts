import { describe, expect, test } from "bun:test";
import { memoryStorage } from "./storage.ts";
import { DAY, ISSUER_SUBS, LICENSE_KEY, LICENSE_SUBS } from "./testing/fixtures.ts";
import { failureOf, useSdkHarness } from "./testing/harness.ts";

const sdk = useSdkHarness();

interface SavedMemory {
  memory: { maxSeenNow?: number; recentReqs?: string[] };
  revocations: Record<string, unknown>;
}

async function savedOf(storage: ReturnType<typeof memoryStorage>): Promise<SavedMemory> {
  return (await sdk.saved(storage)) as unknown as SavedMemory;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("a clock moved forward and corrected (F 5.2, rules a and b; Q-QP3-format-sdk-ts-001)", () => {
  test("seven days ahead and back: clock_rollback until refresh, which answers a document bound to the request", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    sdk.advance(7 * DAY);
    await license.reload();
    expect(license.state).toBe("valid");
    sdk.advance(-7 * DAY);
    await license.reload();
    expect([license.state, license.reason]).toEqual(["expired", "clock_rollback"]);
    await license.refresh();
    expect([license.state, license.reason]).toEqual(["valid", null]);
    const saved = await savedOf(storage);
    expect(saved.memory.maxSeenNow).toBe(Math.floor(sdk.now / 1000));
    const restarted = await sdk.load({ storage });
    expect(restarted.state).toBe("valid");
  });

  test("an activation after the correction recovers too, because its document is bound to the request", async () => {
    const license = await sdk.activated();
    sdk.advance(7 * DAY);
    await license.reload();
    sdk.advance(-7 * DAY);
    await license.reload();
    expect(license.reason).toBe("clock_rollback");
    await license.activate(LICENSE_KEY, { force: true });
    expect(license.state).toBe("valid");
  });

  test("a year ahead with the document past its grace leaves the mark at graceUntil, and a refresh recovers", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const graceUntil = license.details?.graceUntil ?? "";
    sdk.advance(365 * DAY);
    await license.reload();
    expect(license.state).toBe("expired");
    expect((await savedOf(storage)).memory.maxSeenNow).toBe(Date.parse(graceUntil) / 1000);
    sdk.advance(-365 * DAY + 3600);
    await license.reload();
    expect(license.reason).toBe("clock_rollback");
    await license.refresh();
    expect(license.state).toBe("valid");
  });

  test("the fingerprint of each refresh enters recentReqs before the request is sent and is consumed by its answer", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const before = (await savedOf(storage)).memory.recentReqs ?? [];
    expect(before).toHaveLength(0);
    sdk.server.canned.set("refresh", { status: 503 });
    await failureOf(() => license.refresh());
    expect((await savedOf(storage)).memory.recentReqs).toHaveLength(1);
    sdk.server.canned.delete("refresh");
    sdk.advance(120);
    await license.refresh();
    expect((await savedOf(storage)).memory.recentReqs).toHaveLength(1);
  });
});

describe("a client clock behind the server by more than 10 minutes (Q-QP3-T2-003)", () => {
  test("activation and refresh install the document, whose nbf is iat - 86400", async () => {
    sdk.server.skewSeconds = 1200;
    const license = await sdk.activated();
    expect(license.state).toBe("valid");
    sdk.advance(60);
    await license.refresh();
    expect(license.state).toBe("valid");
  });
});

describe("a heartbeat whose list revokes the stored issuer waits for the refresh (F 5.2; Q-QP3-T2-006)", () => {
  test("with the refresh failing, the list of the heartbeat is not applied and the document stays valid", async () => {
    const storage = memoryStorage();
    await sdk.activated(storage);
    await sdk.server.signer.rotateIssuer(ISSUER_SUBS[1] as string);
    await sdk.server.revoke([ISSUER_SUBS[0] as string], 2);
    sdk.server.canned.set("revocations", { status: 204 });
    sdk.server.canned.set("refresh", { status: 503 });
    sdk.server.changed = true;
    sdk.advance(DAY);
    const license = await sdk.load({ storage, autoRefresh: true });
    for (let waited = 0; sdk.server.received("refresh").length === 0 && waited < 200; waited++) {
      await pause(10);
    }
    await pause(20);
    license.close();
    expect(sdk.server.received("heartbeat")).toHaveLength(1);
    expect([license.state, license.has("sso")]).toEqual(["valid", true]);
    expect((await savedOf(storage)).revocations).toEqual({});
  });
});

describe("license metadata numbers (01 5.12; Q-QP3-format-sdk-ts-002)", () => {
  test("fractions and negatives in meta are numbers", async () => {
    const license = sdk.server.licenses.get(LICENSE_KEY);
    sdk.server.licenses.set(LICENSE_KEY, { ...license, metadata: { ratio: 1.5, offset: -2, tiers: [0.5, 2] } });
    const activated = await sdk.activated();
    expect(activated.metadata).toEqual({ ratio: 1.5, offset: -2, tiers: [0.5, 2] });
    expect(JSON.stringify(activated.metadata)).toBe('{"ratio":1.5,"offset":-2,"tiers":[0.5,2]}');
  });
});

describe("links and branding come from the src of the current document (01 5.12; Q-QP3-sdk-go-008)", () => {
  test("with another configured server, links are asked to the src", async () => {
    const storage = memoryStorage();
    await sdk.activated(storage);
    const requested = sdk.server.linksRequests.length;
    sdk.advance(2 * DAY);
    const license = await sdk.load({ storage, server: "http://127.0.0.1:9" });
    await license.refresh();
    expect(sdk.server.linksRequests.length).toBeGreaterThan(requested);
    expect(license.details?.licenseId).toBe(LICENSE_SUBS[LICENSE_KEY]);
  });
});
