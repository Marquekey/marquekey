import { afterAll, expect, test } from "bun:test";
import { once } from "node:events";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { TLSSocket } from "node:tls";
import { ssoIdentities } from "@marquekey/db/enterprise/sso";
import { eq } from "drizzle-orm";
import { createTestCa } from "../../infra/outbound-http.test-ca.ts";
import { createOutboundHttp, isPublicAddress, type OutboundNetwork } from "../../infra/outbound-http.ts";
import { useHarness } from "../../infra/testing.ts";
import type { TestIdp } from "./sso.test-idp.ts";
import { createSsoLab, worldOver } from "./test/sso.test-lab.ts";

const harness = useHarness("sso_outbound");
const PUBLIC_IP = "93.184.216.34";
const LIMITS = async () => ({ timeoutMs: 5000, maxBytes: 1024 * 1024, maxRedirects: 0 });
const servers: { close: () => void }[] = [];

afterAll(() => {
  for (const server of servers) {
    server.close();
  }
});

async function serveIdp(idpOf: () => TestIdp | null, tls?: { cert: string; key: string }) {
  const servernames: string[] = [];
  const listener = async (request: IncomingMessage, response: ServerResponse) => {
    servernames.push(String((request.socket as TLSSocket).servername ?? ""));
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === "string") {
        headers.set(name, value);
      }
    }
    const idp = idpOf();
    if (!idp) {
      response.writeHead(503).end();
      return;
    }
    const answer = await idp.handle(
      new Request(`${new URL(idp.issuer).origin}${request.url}`, {
        method: request.method ?? "GET",
        headers,
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    const responseHeaders: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      responseHeaders[name] = value;
    });
    response.writeHead(answer.status, responseHeaders);
    response.end(Buffer.from(await answer.arrayBuffer()));
  };
  const server = tls ? createHttpsServer(tls, listener) : createHttpServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push({ close: () => server.close() });
  const address = server.address();
  return { port: typeof address === "object" && address ? address.port : 0, servernames };
}

function worldWith(network: OutboundNetwork) {
  return worldOver(harness, createOutboundHttp(network));
}

test("discovery, JWKS and token go through the real outbound client to the IdP over https, at the validated IP with the SNI and the certificate of its hostname", async () => {
  const ca = await createTestCa();
  let idp: TestIdp | null = null;
  const served = await serveIdp(() => idp, await ca.issue("idp.secure.test"));
  const connected: string[] = [];
  const world = worldWith({
    resolve: async (hostname) => (hostname === "idp.secure.test" ? [PUBLIC_IP] : []),
    isAllowed: isPublicAddress,
    connectTo: (address) => {
      connected.push(address);
      return { host: "127.0.0.1", port: served.port };
    },
    plainHttpAllowlist: new Set(),
    ca: ca.certificate,
    limits: LIMITS,
  });
  const lab = await createSsoLab(harness, world, { slug: "secure" });
  idp = lab.idp;
  const { connection } = await lab.activeConnection();
  const done = await lab.login(world.browser(), connection.id, { sub: "sec", email: "sec@secure.test" });
  expect(done.headers.get("location"), done.text).toBe("/dashboard");
  expect(
    await harness.db.select().from(ssoIdentities).where(eq(ssoIdentities.ssoConnectionId, connection.id)),
  ).toHaveLength(1);
  expect([...new Set(connected)]).toEqual([PUBLIC_IP]);
  expect([...new Set(served.servernames)]).toEqual(["idp.secure.test"]);
  expect(lab.idp.requests).toContain("GET /.well-known/openid-configuration");
  expect(lab.idp.requests).toContain("GET /jwks");
  expect(lab.idp.requests).toContain("POST /token");

  let impostorIdp: TestIdp | null = null;
  const wrong = await serveIdp(() => impostorIdp, await ca.issue("other.test"));
  const impostorWorld = worldWith({
    resolve: async () => [PUBLIC_IP],
    isAllowed: isPublicAddress,
    connectTo: () => ({ host: "127.0.0.1", port: wrong.port }),
    plainHttpAllowlist: new Set(),
    ca: ca.certificate,
    limits: LIMITS,
  });
  const impostor = await createSsoLab(harness, impostorWorld, { slug: "impostor" });
  impostorIdp = impostor.idp;
  const refused = await impostor.createConnection(await impostor.ownerBrowser());
  expect([refused.status, (refused.body as { code?: string }).code]).toEqual([502, "idp_unreachable"]);
});

test("the development allowlist lets a plain http IdP on one host and port through the real outbound client, and nothing else", async () => {
  let idp: TestIdp | null = null;
  const served = await serveIdp(() => idp);
  const world = worldWith({
    resolve: async () => [],
    isAllowed: isPublicAddress,
    connectTo: (address, port) => ({ host: address, port }),
    plainHttpAllowlist: new Set([`127.0.0.1:${served.port}`]),
    limits: LIMITS,
  });
  const lab = await createSsoLab(harness, world, {
    slug: "plain",
    host: `127.0.0.1:${served.port}`,
    issuer: `http://127.0.0.1:${served.port}`,
  });
  idp = lab.idp;
  const { connection } = await lab.activeConnection();
  const done = await lab.login(world.browser(), connection.id, { sub: "pla", email: "pla@plain.test" });
  expect(done.headers.get("location"), done.text).toBe("/dashboard");
  const otherPort = await lab.createConnection(await lab.ownerBrowser(), {
    name: "other port",
    issuer: `http://127.0.0.1:${served.port + 1}`,
    domainIds: [],
  });
  expect(otherPort.status).toBe(400);
});
