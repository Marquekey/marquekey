import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { memoryStorage } from "./storage.ts";
import { DAY, LICENSE_KEY } from "./testing/fixtures.ts";
import { claimsOf, failureOf, until, useSdkHarness } from "./testing/harness.ts";
import type { LicenseStorage } from "./types.ts";

const sdk = useSdkHarness();

interface Call {
  path: string;
  headers: Record<string, unknown>;
  body: { request?: string; usage?: Record<string, number> };
}

interface FakeRelay {
  url: string;
  calls: Call[];
  isReady: boolean;
  changed: boolean;
  reason: string | undefined;
  close(): Promise<void>;
}

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
});

function queued() {
  return {
    code: "activation_queued",
    message: "The activation is queued in the relay",
    docUrl: "https://docs.marquekey.com/errors/activation_queued",
    nextStep: "Export the relay",
    relay: true,
  };
}

async function startRelay(): Promise<FakeRelay> {
  const times = () => ({
    renewAfter: new Date(sdk.now + DAY * 1000).toISOString(),
    serverTime: new Date(sdk.now).toISOString(),
  });
  const relay: FakeRelay = {
    url: "",
    calls: [],
    isReady: false,
    changed: false,
    reason: undefined,
    close: async () => undefined,
  };
  let bundle = "";
  const answer = async (path: string, token: string) => {
    if (path.endsWith("/activate")) {
      if (!relay.isReady) {
        return { status: 409, body: queued() };
      }
      bundle = await sdk.server.answerOffline(token);
      return { status: 200, body: { activationId: "act_01JB7R1N8C4D5E6F7G8H9J0K1M", bundle, ...times(), relay: true } };
    }
    if (path.endsWith("/deactivate")) {
      return { status: 200, body: { deactivatedAt: new Date(sdk.now).toISOString(), relay: true } };
    }
    if (relay.changed) {
      bundle = await sdk.server.answerOffline(token);
    }
    const check = { serverStatus: "active", changed: relay.changed, ...times(), relay: true };
    const reason = relay.reason === undefined ? {} : { reason: relay.reason };
    relay.reason = undefined;
    if (path.endsWith("/heartbeat")) {
      return { status: 200, body: { ...check, ...reason } };
    }
    relay.changed = false;
    return { status: 200, body: { ...check, ...reason, bundle } };
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const path = (request.url ?? "").split("?")[0] ?? "";
      if (request.method === "GET") {
        response.writeHead(204).end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Call["body"];
      relay.calls.push({ path, headers: request.headers, body });
      const { status, body: reply } = await answer(path, body.request ?? "");
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  relay.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return relay;
}

async function relayed(storage: LicenseStorage = memoryStorage()) {
  const relay = await startRelay();
  relay.isReady = true;
  const license = await sdk.load({ storage, server: relay.url });
  await license.activate(LICENSE_KEY);
  return { relay, license };
}

function typOf(call: Call | undefined) {
  const [header = ""] = (call?.body.request ?? "").split(".");
  return (JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { typ: string }).typ;
}

describe("an instance behind marquekey-relay (07 5.9.3, 01 5.12)", () => {
  test("a queued activation fails with its code, keeps the relay mark, and the next try installs the document", async () => {
    const storage = memoryStorage();
    const relay = await startRelay();
    const license = await sdk.load({ storage, server: relay.url });
    const failure = await failureOf(() => license.activate(LICENSE_KEY));
    expect(failure.code).toBe("activation_queued");
    expect((await sdk.saved(storage)).relay).toBe(relay.url);
    expect(license.state).toBe("unlicensed");
    relay.isReady = true;
    await license.activate(LICENSE_KEY);
    expect(license.state).toBe("valid");
  });

  test("refresh travels as a signed request in the body, to the relay and never to the src of the document", async () => {
    const { relay, license } = await relayed();
    relay.changed = true;
    sdk.advance(DAY);
    const before = license.details?.issuedAt;
    await license.refresh();
    const [call] = relay.calls.filter((entry) => entry.path === "/v1/instance/refresh");
    expect(typOf(call)).toBe("refresh-request+jwt");
    expect(call?.headers["marquekey-instance-signature"]).toBeUndefined();
    expect(sdk.server.received("refresh")).toHaveLength(0);
    expect(license.details?.issuedAt).not.toBe(before);
  });

  test("the last usage stays in each request because the relay keeps only the newest one", async () => {
    const { relay, license } = await relayed();
    license.reportUsage({ seats: 3 });
    await license.refresh();
    sdk.advance(120);
    await license.refresh();
    const refreshes = relay.calls.filter((entry) => entry.path === "/v1/instance/refresh");
    expect(refreshes.map((entry) => entry.body.usage)).toEqual([{ seats: 3 }, { seats: 3 }]);
    expect(claimsOf(JSON.stringify(refreshes[1]?.body)).usage).toEqual({ seats: 3 });
  });

  test("request_expired on a heartbeat makes the instance send a new request", async () => {
    const storage = memoryStorage();
    const { relay } = await relayed(storage);
    relay.reason = "request_expired";
    sdk.advance(DAY + 1);
    const job = await sdk.load({ storage, server: relay.url, autoRefresh: true });
    await until(() => relay.calls.some((entry) => entry.path === "/v1/instance/refresh"));
    job.close();
    expect(relay.calls.some((entry) => entry.path === "/v1/instance/heartbeat")).toBe(true);
  });

  test("deactivate drops the document first and hands a signed request to the relay", async () => {
    const storage = memoryStorage();
    const { relay, license } = await relayed(storage);
    await license.deactivate();
    const call = relay.calls.at(-1);
    expect(call?.path).toBe("/v1/instance/deactivate");
    expect(typOf(call)).toBe("deactivation-request+jwt");
    const saved = await sdk.saved(storage);
    expect([license.state, saved.bundle, saved.pendingDeactivation]).toEqual(["unlicensed", undefined, undefined]);
    expect(saved.relay).toBe(relay.url);
  });

  test("a paused copy behind the relay stays paused, since the relay never compares epochs", async () => {
    const { license } = await relayed();
    await license.markRestored();
    await license.refresh();
    expect([license.state, license.reason]).toEqual(["paused", "takeover_required"]);
  });

  test("another installation server leaves relay mode", async () => {
    const storage = memoryStorage();
    const { relay, license } = await relayed(storage);
    await license.setServer(sdk.server.url);
    sdk.advance(DAY);
    await license.refresh().catch(() => undefined);
    expect(relay.calls.filter((entry) => entry.path === "/v1/instance/refresh")).toHaveLength(0);
  });
});
