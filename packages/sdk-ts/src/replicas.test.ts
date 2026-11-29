import { describe, expect, test } from "bun:test";
import { memoryStorage } from "./storage.ts";
import { DAY, problem } from "./testing/fixtures.ts";
import { copyOf, failureOf, settled, until, useSdkHarness } from "./testing/harness.ts";
import type { License, LicenseStorage, StoredLicense } from "./types.ts";

const sdk = useSdkHarness();

function changeOf(license: License): Promise<License> {
  return new Promise((resolve) => {
    const stop = license.onChange((next) => {
      stop();
      resolve(next);
    });
  });
}

describe("several replicas on one adapter with compareAndSet and subscribe (01 5.12, G02)", () => {
  test("the replica with autoRefresh refreshes once and the one without it receives the bundle by subscribe", async () => {
    const storage = memoryStorage();
    await sdk.activated(storage);
    const replica = await sdk.load({ storage });
    sdk.advance(DAY);
    sdk.server.changed = true;
    const received = changeOf(replica);
    const job = await sdk.load({ storage, autoRefresh: true });
    await Promise.all([received, changeOf(job)]);
    job.close();
    expect(sdk.server.received("refresh")).toHaveLength(1);
    expect(replica.serverStatus).toBe("active");
    sdk.advance(30 * DAY - DAY + 60);
    expect([job.state, replica.state]).toEqual(["valid", "valid"]);
  });

  test("a refresh from the job keeps every replica on the same document", async () => {
    const storage = memoryStorage();
    const job = await sdk.activated(storage);
    const replica = await sdk.load({ storage });
    sdk.advance(DAY);
    sdk.server.changed = true;
    const received = changeOf(replica);
    await job.refresh({ reason: "job" });
    await received;
    sdk.advance(30 * DAY - DAY + 60);
    expect([job.state, replica.state, sdk.server.received("refresh").length]).toEqual(["valid", "valid", 1]);
  });

  test("a write from a stale replica is rebased on the newest state instead of overwriting it", async () => {
    const storage = memoryStorage();
    const job = await sdk.activated(storage);
    const replica = await sdk.load({ storage });
    replica.close();
    sdk.advance(DAY);
    sdk.server.changed = true;
    await job.refresh();
    const refreshed = (await sdk.saved(storage)).bundle;
    await replica.setServer("https://licenses.acme.test");
    const saved = await sdk.saved(storage);
    expect([saved.bundle, saved.server]).toEqual([refreshed, "https://licenses.acme.test"]);
  });

  test("markRestored in one replica pauses the other", async () => {
    const storage = memoryStorage();
    const first = await sdk.activated(storage);
    const second = await sdk.load({ storage });
    const paused = changeOf(second);
    await first.markRestored();
    await paused;
    expect([first.state, second.state]).toEqual(["paused", "paused"]);
  });

  test("two replicas that start on an empty adapter end with one identity", async () => {
    const storage = memoryStorage();
    const [first, second] = await Promise.all([sdk.load({ storage }), sdk.load({ storage })]);
    await first.activate("mk_lic_test_correct-horse-battery-staple");
    await settled();
    expect(second.state).toBe("valid");
    expect(second.has("sso")).toBe(true);
  });

  test("reload re-reads and re-verifies what another process wrote", async () => {
    let current: StoredLicense | null = null;
    const shared: LicenseStorage = {
      read: async () => current,
      write: async (next) => {
        current = next;
      },
    };
    const job = await sdk.activated(shared);
    const replica = await sdk.load({ storage: shared });
    await job.markRestored();
    expect(replica.state).toBe("valid");
    await replica.reload();
    expect(replica.state).toBe("paused");
  });

  test("an adapter that keeps refusing writes is invalid_config instead of looping", async () => {
    const storage = memoryStorage();
    const license = await sdk.load({ storage });
    const refusing: LicenseStorage = { ...storage, compareAndSet: async () => false };
    const stuck = await sdk.load({ storage: refusing });
    expect((await failureOf(() => stuck.setServer("https://licenses.acme.test"))).code).toBe("invalid_config");
    expect(license.state).toBe("unlicensed");
  });
});

describe("refresh({ reason }) with timeout and backoff (01 5.12, G02)", () => {
  test("a server that does not answer fails at timeoutMs with network_error", async () => {
    const storage = memoryStorage();
    await sdk.activated(storage);
    const license = await sdk.load({ storage, timeoutMs: 50 });
    sdk.server.hangs = true;
    const started = Date.now();
    expect((await failureOf(() => license.refresh({ reason: "manual" }))).code).toBe("network_error");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(license.state).toBe("valid");
  });

  test("after a failure the next refresh within 60 seconds does not call the server", async () => {
    const license = await sdk.activated();
    sdk.server.canned.set("refresh", { status: 503 });
    expect((await failureOf(() => license.refresh({ reason: "startup" }))).code).toBe("server_error");
    sdk.server.canned.delete("refresh");
    sdk.advance(59);
    expect((await failureOf(() => license.refresh({ reason: "limit_reached" }))).code).toBe("server_error");
    expect(sdk.server.received("refresh")).toHaveLength(1);
    sdk.advance(1);
    await license.refresh({ reason: "manual" });
    expect(sdk.server.received("refresh")).toHaveLength(2);
  });

  test("a rejection that is not transient does not start the backoff", async () => {
    const license = await sdk.activated();
    sdk.server.canned.set("refresh", problem("invalid_signature", 401));
    await failureOf(() => license.refresh());
    sdk.server.canned.delete("refresh");
    await license.refresh();
    expect(sdk.server.received("refresh")).toHaveLength(2);
  });
});

describe("a late check-in reply never overwrites newer state of another replica (01 5.12, G02)", () => {
  async function replicasWithCopy() {
    const storage = memoryStorage();
    const first = await sdk.activated(storage);
    const second = await sdk.load({ storage });
    const copy = await sdk.load({ storage: await copyOf(storage) });
    return { storage, first, second, copy };
  }

  async function takeOverFrom(copy: License) {
    await copy.markRestored();
    await failureOf(() => copy.refresh());
    await copy.confirmTakeover();
  }

  test("a stale revoked superseded reply does not wipe the bundle another replica took back", async () => {
    const { storage, first, second, copy } = await replicasWithCopy();
    await takeOverFrom(copy);
    sdk.advance(60);
    const release = sdk.server.hold("refresh");
    const late = first.refresh();
    await until(() => sdk.server.received("refresh").length === 2);
    await second.refresh();
    await second.confirmTakeover();
    const bundle = (await sdk.saved(storage)).bundle;
    expect(bundle).toBeDefined();
    release();
    await late;
    await settled();
    expect([(await sdk.saved(storage)).bundle, first.state, second.state]).toEqual([bundle, "valid", "valid"]);
  });

  test("a stale active reply does not bring back a copy that was superseded meanwhile", async () => {
    const { storage, first, second, copy } = await replicasWithCopy();
    sdk.advance(DAY);
    sdk.server.changed = true;
    const release = sdk.server.hold("refresh");
    const late = first.refresh();
    await until(() => sdk.server.received("refresh").length === 1);
    sdk.server.changed = false;
    await takeOverFrom(copy);
    await second.refresh();
    expect((await sdk.saved(storage)).bundle).toBeUndefined();
    release();
    await late;
    await settled();
    expect([(await sdk.saved(storage)).bundle, first.state, second.state]).toEqual([
      undefined,
      "unlicensed",
      "unlicensed",
    ]);
  });
});
