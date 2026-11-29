import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { memoryStorage } from "./storage.ts";
import { DAY, LICENSE_KEY } from "./testing/fixtures.ts";
import { useSdkHarness } from "./testing/harness.ts";

const sdk = useSdkHarness();
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
});

function fingerprintOf(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

interface Relay {
  url: string;
  tokens: string[];
  exported: string | undefined;
  answerFor: string | undefined;
  isOld: boolean;
}

async function startRelay(): Promise<Relay> {
  const relay: Relay = { url: "", tokens: [], exported: undefined, answerFor: undefined, isOld: false };
  let bundle = "";
  const times = () => ({
    renewAfter: new Date(sdk.now + DAY * 1000).toISOString(),
    serverTime: new Date(sdk.now).toISOString(),
  });
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      const path = (request.url ?? "").split("?")[0] ?? "";
      if (request.method === "GET") {
        response.writeHead(204).end();
        return;
      }
      const token = (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { request: string }).request;
      relay.tokens.push(token);
      let body: unknown;
      if (path.endsWith("/activate")) {
        bundle = await sdk.server.answerOffline(token);
        body = { activationId: "act_01JB7R1N8C4D5E6F7G8H9J0K1M", bundle, ...times(), relay: true };
      } else {
        const changed = relay.answerFor !== undefined;
        if (relay.answerFor !== undefined) {
          bundle = await sdk.server.answerOffline(relay.answerFor);
          relay.answerFor = undefined;
          relay.exported = undefined;
        }
        const req = relay.isOld ? {} : { req: fingerprintOf(relay.exported ?? token) };
        const check = { serverStatus: "active", changed, ...times(), relay: true, ...req };
        body = path.endsWith("/heartbeat") ? check : { ...check, bundle };
      }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  relay.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return relay;
}

async function recentReqsOf(storage: ReturnType<typeof memoryStorage>): Promise<string[]> {
  const saved = (await sdk.saved(storage)) as { memory: { recentReqs?: string[] } };
  return saved.memory.recentReqs ?? [];
}

async function scenario(checkIns: number, isOld = false) {
  const storage = memoryStorage();
  const relay = await startRelay();
  relay.isOld = isOld;
  const license = await sdk.load({ storage, server: relay.url });
  await license.activate(LICENSE_KEY);
  await license.refresh();
  const exported = relay.tokens.at(-1) ?? "";
  relay.exported = exported;
  for (let i = 0; i < checkIns; i++) {
    sdk.advance(3600);
    await license.refresh();
  }
  const recentReqs = await recentReqsOf(storage);
  sdk.advance(7 * DAY);
  await license.reload();
  sdk.advance(-7 * DAY);
  await license.reload();
  const before = [license.state, license.reason];
  relay.answerFor = exported;
  await license.refresh();
  return { recentReqs, exported, before, after: [license.state, license.reason], relay, storage };
}

describe("rule (b) of the clock behind a relay that keeps the exported request (F 5.5, 07 5.9.3)", () => {
  test("after 8 hourly check-ins the exported request is still in recentReqs and its answer recovers the clock", async () => {
    const result = await scenario(8);
    expect(result.recentReqs).toContain(fingerprintOf(result.exported));
    expect(result.before).toEqual(["expired", "clock_rollback"]);
    expect(result.after).toEqual(["valid", null]);
  });

  test("behind a relay only the fingerprint the relay answers enters recentReqs", async () => {
    const result = await scenario(8);
    const fromRelay = result.recentReqs.filter((req) => result.relay.tokens.map(fingerprintOf).includes(req));
    expect(fromRelay).toEqual([fingerprintOf(result.exported)]);
  });

  test("a relay that answers no req keeps the fingerprint of each request it took", async () => {
    const storage = memoryStorage();
    const relay = await startRelay();
    relay.isOld = true;
    const license = await sdk.load({ storage, server: relay.url });
    await license.activate(LICENSE_KEY);
    await license.refresh();
    await license.refresh();
    const recentReqs = await recentReqsOf(storage);
    for (const token of relay.tokens.slice(-2)) {
      expect(recentReqs).toContain(fingerprintOf(token));
    }
  });
});
