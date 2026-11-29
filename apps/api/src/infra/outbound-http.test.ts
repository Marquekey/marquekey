import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { test } from "node:test";
import type { TLSSocket } from "node:tls";
import { createTestCa } from "./outbound-http.test-ca.ts";
import {
  canonicalAddress,
  createOutboundHttp,
  isPrivateAddress,
  isPublicAddress,
  MARQUEKEY_USER_AGENT,
  OutboundError,
  type OutboundNetwork,
  publicOutboundNetwork,
} from "./outbound-http.ts";

test("private, loopback, link-local, shared, documentation, multicast and reserved IPv4 ranges are not public", () => {
  for (const address of [
    "0.1.2.3",
    "10.0.0.53",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.7",
    "203.0.113.10",
    "224.0.0.251",
    "240.0.0.1",
    "255.255.255.255",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "198.41.0.4", "11.0.0.1"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("IPv6 is public only in global unicast, and an IPv6 that embeds an IPv4 is judged as that IPv4", () => {
  for (const address of [
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fec0::1",
    "ff02::1",
    "100::1",
    "2001:db8::1",
    "2001::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::7f00:1",
    "::127.0.0.1",
    "64:ff9b::7f00:1",
    "64:ff9b::10.0.0.1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "2002:a00:1::1",
    "fe80::1%en0",
    "not-an-ip",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of [
    "2606:4700:4700::1111",
    "2001:503:ba3e::2:30",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:808:808::1",
  ]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

interface Served {
  port: number;
  hits: { host: string; path: string; servername: string | null }[];
  close: () => Promise<void>;
}

async function serve(
  respond: (request: IncomingMessage, response: ServerResponse) => void,
  tls?: { cert: string; key: string },
): Promise<Served> {
  const hits: Served["hits"] = [];
  const listener = (request: IncomingMessage, response: ServerResponse) => {
    const socket = request.socket as TLSSocket;
    hits.push({
      host: request.headers.host ?? "",
      path: request.url ?? "",
      servername: typeof socket.servername === "string" ? socket.servername : null,
    });
    respond(request, response);
  };
  const server = tls ? createHttpsServer(tls, listener) : createHttpServer(listener);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    hits,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function testNetwork(options: {
  resolve: (hostname: string) => string[] | Promise<string[]>;
  port: number;
  ca?: string;
  allowlist?: string[];
  timeoutMs?: number;
}) {
  const connected: string[] = [];
  const network: OutboundNetwork = {
    resolve: async (hostname) => options.resolve(hostname),
    isAllowed: isPublicAddress,
    connectTo: (address) => {
      connected.push(address);
      return { host: "127.0.0.1", port: options.port };
    },
    plainHttpAllowlist: new Set(options.allowlist ?? []),
    ...(options.ca ? { ca: options.ca } : {}),
    limits: async () => ({ timeoutMs: options.timeoutMs ?? 2000, maxBytes: 1024, maxRedirects: 3 }),
  };
  return { http: createOutboundHttp(network), connected };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof OutboundError, String(error));
  return error.code;
}

const ca = await createTestCa();
const PUBLIC_IP = "93.184.216.34";
const testLimits = async () => ({ timeoutMs: 2000, maxBytes: 1024 * 1024, maxRedirects: 3 });

test("only https is allowed, except the host and port pairs of the development allowlist", async () => {
  const server = await serve((_request, response) => response.end("ok"));
  try {
    const plain = testNetwork({ resolve: () => [PUBLIC_IP], port: server.port });
    assert.equal(await failure(plain.http.fetch("http://idp.test/x")), "unreachable");
    assert.equal(plain.connected.length, 0);
    const allowed = testNetwork({ resolve: () => ["127.0.0.1"], port: server.port, allowlist: ["idp.lab.test:80"] });
    const response = await allowed.http.fetch("http://idp.lab.test/x");
    assert.equal(await response.text(), "ok");
    assert.equal(allowed.http.allowsPlainHttp(new URL("http://idp.lab.test/")), true);
    assert.equal(allowed.http.allowsPlainHttp(new URL("http://idp.lab.test:8080/")), false);
    assert.equal(await failure(allowed.http.fetch("http://idp.lab.test:8080/x")), "unreachable");
  } finally {
    await server.close();
  }
});

test("an IP of the development allowlist also matches a name that resolves to it, and another private IP doesn't", async () => {
  const server = await serve((_request, response) => response.end("ok"));
  try {
    const lab = testNetwork({
      resolve: (hostname) => [hostname.includes("192-168-252-13") ? "192.168.252.13" : "192.168.252.99"],
      port: server.port,
      allowlist: ["192.168.252.13:80"],
    });
    const options = { allowPublicHttp: true, allowOwnAddresses: true };
    const reached = await lab.http.fetch("http://web-k3x9.192-168-252-13.sslip.io/probe", options);
    assert.equal(await reached.text(), "ok");
    assert.deepEqual(lab.connected, ["192.168.252.13"]);
    assert.equal(
      await failure(lab.http.fetch("http://web-k3x9.192-168-252-99.sslip.io/probe", options)),
      "address_not_allowed",
    );
    assert.deepEqual(lab.connected, ["192.168.252.13"]);
  } finally {
    await server.close();
  }
});

test("a host that resolves to a private, loopback or embedded IPv4 address is never contacted", async () => {
  for (const address of [
    "10.0.0.5",
    "127.0.0.1",
    "169.254.169.254",
    "::ffff:127.0.0.1",
    "::7f00:1",
    "64:ff9b::7f00:1",
  ]) {
    const network = testNetwork({ resolve: () => [address], port: 1 });
    assert.equal(
      await failure(network.http.fetch("https://idp.test/.well-known/openid-configuration")),
      "address_not_allowed",
    );
    assert.equal(network.connected.length, 0, address);
  }
  const literal = testNetwork({ resolve: () => [], port: 1 });
  assert.equal(await failure(literal.http.fetch("https://127.0.0.1/x")), "address_not_allowed");
  assert.equal(await failure(literal.http.fetch("https://[::1]/x")), "address_not_allowed");
  const mixed = testNetwork({ resolve: () => [PUBLIC_IP, "10.0.0.5"], port: 1 });
  assert.equal(await failure(mixed.http.fetch("https://idp.test/x")), "address_not_allowed");
});

test("a host that resolves first to a public IP and then to loopback never reaches loopback: every redirect is resolved and checked again", async () => {
  const material = await ca.issue("idp.test");
  const server = await serve((request, response) => {
    if (request.url === "/start") {
      response.writeHead(302, { location: "https://idp.test/next" }).end();
      return;
    }
    response.end("reached");
  }, material);
  let lookups = 0;
  try {
    const network = testNetwork({
      resolve: () => {
        lookups += 1;
        return lookups === 1 ? [PUBLIC_IP] : ["127.0.0.1"];
      },
      port: server.port,
      ca: ca.certificate,
    });
    assert.equal(await failure(network.http.fetch("https://idp.test/start")), "address_not_allowed");
    assert.deepEqual(network.connected, [PUBLIC_IP]);
    assert.deepEqual(
      server.hits.map((hit) => hit.path),
      ["/start"],
    );
  } finally {
    await server.close();
  }
});

test("redirects stop after three, and a response larger than allowed or too slow fails", async () => {
  const material = await ca.issue("idp.test");
  const server = await serve((request, response) => {
    if (request.url?.startsWith("/loop")) {
      response.writeHead(302, { location: `/loop${(request.url.length % 7) + 1}` }).end();
      return;
    }
    if (request.url === "/large") {
      response.end("x".repeat(4096));
      return;
    }
    if (request.url === "/manual") {
      response.writeHead(302, { location: "/elsewhere" }).end();
    }
  }, material);
  try {
    const network = testNetwork({ resolve: () => [PUBLIC_IP], port: server.port, ca: ca.certificate, timeoutMs: 300 });
    assert.equal(await failure(network.http.fetch("https://idp.test/loop")), "invalid_response");
    assert.equal(server.hits.length, 4);
    assert.equal(await failure(network.http.fetch("https://idp.test/large")), "invalid_response");
    const manual = await network.http.fetch("https://idp.test/manual", { redirect: "manual" });
    assert.equal(manual.status, 302);
    assert.equal(await failure(network.http.fetch("https://idp.test/slow")), "unreachable");
  } finally {
    await server.close();
  }
});

test("the deadline covers the whole request: a server that sends a byte now and then, a slow DNS lookup or the signal of the caller stop it", async () => {
  const drips: NodeJS.Timeout[] = [];
  const server = await serve((_request, response) => {
    response.writeHead(200);
    drips.push(setInterval(() => response.write("x"), 50));
  });
  try {
    const plain = testNetwork({
      resolve: () => [PUBLIC_IP],
      port: server.port,
      allowlist: ["idp.test:80"],
      timeoutMs: 300,
    });
    const startedAt = Date.now();
    assert.equal(await failure(plain.http.fetch("http://idp.test/drip")), "unreachable");
    assert.ok(Date.now() - startedAt < 2000, "the drip did not keep the request open");
    const slowDns = testNetwork({ resolve: () => new Promise(() => {}), port: server.port, timeoutMs: 300 });
    assert.equal(await failure(slowDns.http.fetch("https://idp.test/")), "unreachable");
    const controller = new AbortController();
    const aborted = failure(
      testNetwork({
        resolve: () => [PUBLIC_IP],
        port: server.port,
        allowlist: ["idp.test:80"],
        timeoutMs: 5000,
      }).http.fetch("http://idp.test/drip", { signal: controller.signal }),
    );
    setTimeout(() => controller.abort(), 100);
    assert.equal(await aborted, "unreachable");
  } finally {
    for (const drip of drips) {
      clearInterval(drip);
    }
    await server.close();
  }
});

test("https connects to the validated IP with the SNI and the certificate of the hostname, and rejects a certificate of another hostname", async () => {
  const good = await serve((_request, response) => response.end("secure"), await ca.issue("idp.secure.test"));
  const wrong = await serve((_request, response) => response.end("wrong"), await ca.issue("other.test"));
  try {
    const network = testNetwork({ resolve: () => [PUBLIC_IP], port: good.port, ca: ca.certificate });
    const response = await network.http.fetch("https://idp.secure.test/hello");
    assert.equal(await response.text(), "secure");
    assert.deepEqual(network.connected, [PUBLIC_IP]);
    assert.deepEqual(good.hits, [{ host: "idp.secure.test", path: "/hello", servername: "idp.secure.test" }]);
    const mismatched = testNetwork({ resolve: () => [PUBLIC_IP], port: wrong.port, ca: ca.certificate });
    assert.equal(await failure(mismatched.http.fetch("https://idp.secure.test/hello")), "unreachable");
    assert.equal(wrong.hits.length, 0);
    const untrusted = testNetwork({ resolve: () => [PUBLIC_IP], port: good.port });
    assert.equal(await failure(untrusted.http.fetch("https://idp.secure.test/hello")), "unreachable");
  } finally {
    await good.close();
    await wrong.close();
  }
});

test("every outbound request carries the neutral User-Agent of the instance", async () => {
  const agents: (string | undefined)[] = [];
  const server = await serve((request, response) => {
    agents.push(request.headers["user-agent"]);
    response.end("ok");
  });
  try {
    const { http } = testNetwork({ resolve: () => ["127.0.0.1"], port: server.port, allowlist: ["idp.lab.test:80"] });
    await http.fetch("http://idp.lab.test/a", { headers: { "user-agent": "some-library/1.0" } });
    await http.fetch("http://idp.lab.test/b");
    assert.deepEqual(agents, [MARQUEKEY_USER_AGENT, MARQUEKEY_USER_AGENT]);
    assert.match(MARQUEKEY_USER_AGENT, /^marquekey\/\d+\.\d+\.\d+$/);
  } finally {
    await server.close();
  }
});

test("private addresses are RFC 1918 and fc00::/7, never loopback, link-local, metadata or public ones", () => {
  for (const address of [
    "10.0.0.5",
    "172.16.3.4",
    "172.31.255.255",
    "192.168.1.10",
    "::ffff:10.1.2.3",
    "fd12:3456::1",
    "fc00::1",
  ]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "fd00:ec2::254",
    "::1",
    "fe80::1",
    "100.64.0.1",
    "172.32.0.1",
    "8.8.8.8",
    "fc::1",
    "not-an-ip",
  ]) {
    assert.equal(isPrivateAddress(address), false, address);
  }
});

test("the instance network allows private ranges only when asked, and never the addresses of the instance itself", () => {
  const network = publicOutboundNetwork({
    limits: testLimits,
    blockedAddresses: () => ["10.0.0.9", PUBLIC_IP],
    plainHttpAllowlist: [],
  });
  assert.equal(network.isAllowed("10.0.0.5", false), false);
  assert.equal(network.isAllowed("10.0.0.5", true), true);
  assert.equal(network.isAllowed("100.64.0.5", false), false);
  assert.equal(network.isAllowed("100.64.0.5", true), true);
  assert.equal(network.isAllowed("10.0.0.9", true), false);
  assert.equal(network.isAllowed(PUBLIC_IP, false), false);
  assert.equal(network.isAllowed("1.1.1.1", false), true);
  for (const address of ["127.0.0.1", "169.254.169.254", "fd00:ec2::254", "::1"]) {
    assert.equal(network.isAllowed(address, true), false, address);
  }
});

test("a check of the instance's own certificate may reach its public address, and nothing private", () => {
  const network = publicOutboundNetwork({
    limits: testLimits,
    blockedAddresses: () => ["10.0.0.9", PUBLIC_IP],
    plainHttpAllowlist: [],
  });
  assert.equal(network.isAllowed(PUBLIC_IP, false, true), true);
  assert.equal(network.isAllowed("10.0.0.9", false, true), false);
  assert.equal(network.isAllowed("127.0.0.1", false, true), false);
});

test("an IPv6 form of a blocked or private IPv4 is judged as that IPv4, with or without allowPrivate", () => {
  for (const [address, canonical] of [
    ["::ffff:10.0.0.9", "10.0.0.9"],
    ["::FFFF:a00:9", "10.0.0.9"],
    ["::ffff:0a00:0009", "10.0.0.9"],
    ["0:0:0:0:0:ffff:10.0.0.9", "10.0.0.9"],
    ["::10.0.0.9", "10.0.0.9"],
    ["64:ff9b::a00:9", "10.0.0.9"],
    ["2001:DB8:0::1", "2001:db8:0:0:0:0:0:1"],
    ["fd00:ec2:0::254", "fd00:ec2:0:0:0:0:0:254"],
    ["192.168.1.1", "192.168.1.1"],
  ] as const) {
    assert.equal(canonicalAddress(address), canonical, address);
  }
  const network = publicOutboundNetwork({
    limits: testLimits,
    blockedAddresses: () => ["10.0.0.9", "::ffff:10.0.0.10", "fd12::7"],
    plainHttpAllowlist: [],
  });
  for (const address of [
    "10.0.0.9",
    "::ffff:10.0.0.9",
    "::ffff:a00:9",
    "::10.0.0.9",
    "64:ff9b::a00:9",
    "10.0.0.10",
    "fd12:0::7",
    "fd00:ec2:0:0::254",
  ]) {
    assert.equal(network.isAllowed(address, true), false, address);
  }
  assert.equal(network.isAllowed("::ffff:a00:5", true), true);
  assert.equal(network.isAllowed("::ffff:a00:5", false), false);
  assert.equal(isPrivateAddress("::ffff:a00:5"), true);
});

test("credentials are not sent again when a redirect goes to another origin", async () => {
  const seen: (string | undefined)[] = [];
  const server = await serve((request, response) => {
    seen.push(request.headers.authorization);
    if (request.url === "/start") {
      response.writeHead(302, { location: "http://other.example.test/next" }).end();
      return;
    }
    response.end("ok");
  });
  try {
    const http = createOutboundHttp({
      ...publicOutboundNetwork({ limits: testLimits, blockedAddresses: () => [], plainHttpAllowlist: [] }),
      resolve: async (hostname) => [hostname === "one.example.test" ? "10.0.0.5" : "10.0.0.6"],
      connectTo: () => ({ host: "127.0.0.1", port: server.port }),
    });
    const response = await http.fetch("http://one.example.test/start", {
      headers: { authorization: "Bearer secret-1" },
      allowPrivate: true,
      allowHttp: true,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["Bearer secret-1", undefined]);
  } finally {
    await server.close();
  }
});

function instanceNetwork(resolved: string[], port: number, blocked: string[] = []) {
  const connected: string[] = [];
  const network: OutboundNetwork = {
    ...publicOutboundNetwork({ limits: testLimits, blockedAddresses: () => [...blocked], plainHttpAllowlist: [] }),
    resolve: async () => resolved,
    connectTo: (address) => {
      connected.push(address);
      return { host: "127.0.0.1", port };
    },
  };
  return { http: createOutboundHttp(network), connected };
}

test("allowPrivate with allowHttp reaches a private plain http host, and plain http stays closed toward public addresses", async () => {
  const server = await serve((_request, response) => response.end("private"));
  try {
    const privateHost = instanceNetwork(["10.0.0.5"], server.port);
    assert.equal(await failure(privateHost.http.fetch("http://loki.internal/ready")), "unreachable");
    assert.equal(
      await failure(privateHost.http.fetch("https://loki.internal/ready", { allowHttp: true })),
      "address_not_allowed",
    );
    const response = await privateHost.http.fetch("http://loki.internal/ready", {
      allowPrivate: true,
      allowHttp: true,
    });
    assert.equal(await response.text(), "private");
    assert.deepEqual(privateHost.connected, ["10.0.0.5"]);
    const publicHost = instanceNetwork([PUBLIC_IP], server.port);
    assert.equal(
      await failure(publicHost.http.fetch("http://logs.example.test/", { allowPrivate: true, allowHttp: true })),
      "address_not_allowed",
    );
    const ownAddress = instanceNetwork(["10.0.0.9"], server.port, ["10.0.0.9"]);
    assert.equal(
      await failure(ownAddress.http.fetch("http://db.internal/", { allowPrivate: true, allowHttp: true })),
      "address_not_allowed",
    );
    assert.equal(publicHost.connected.length + ownAddress.connected.length, 0);
  } finally {
    await server.close();
  }
});

test("allowPublicHttp reaches a public plain http host, the HTTP-01 check, and still refuses private addresses", async () => {
  const server = await serve((_request, response) => response.end("token"));
  try {
    const publicHost = instanceNetwork([PUBLIC_IP], server.port);
    const response = await publicHost.http.fetch("http://app.example.test/.well-known/acme-challenge/probe", {
      allowPublicHttp: true,
    });
    assert.equal(await response.text(), "token");
    const privateHost = instanceNetwork(["10.0.0.5"], server.port);
    assert.equal(
      await failure(privateHost.http.fetch("http://app.internal/", { allowPublicHttp: true })),
      "address_not_allowed",
    );
    assert.deepEqual(privateHost.connected, []);
  } finally {
    await server.close();
  }
});

test("maxRedirects 0 refuses to follow a redirect and timeoutMs replaces the time limit of the network", async () => {
  const material = await ca.issue("logs.example.test");
  const server = await serve((request, response) => {
    if (request.url === "/slow") {
      return;
    }
    response.writeHead(302, { location: "https://logs.example.test/next" }).end();
  }, material);
  try {
    const network = testNetwork({ resolve: () => [PUBLIC_IP], port: server.port, ca: ca.certificate, timeoutMs: 5000 });
    assert.equal(
      await failure(network.http.fetch("https://logs.example.test/start", { maxRedirects: 0 })),
      "invalid_response",
    );
    assert.equal(server.hits.length, 1);
    const startedAt = Date.now();
    assert.equal(
      await failure(network.http.fetch("https://logs.example.test/slow", { timeoutMs: 200 })),
      "unreachable",
    );
    assert.ok(Date.now() - startedAt < 2000);
  } finally {
    await server.close();
  }
});

test("redirect manual answers a 302 without a second request, and maxBytes replaces the size limit of the network", async () => {
  const material = await ca.issue("api.provider.test");
  const server = await serve((request, response) => {
    if (request.url === "/large") {
      response.end("x".repeat(4096));
      return;
    }
    response.writeHead(302, { location: "https://elsewhere.test/servers" }).end();
  }, material);
  try {
    const network = testNetwork({ resolve: () => [PUBLIC_IP], port: server.port, ca: ca.certificate });
    const moved = await network.http.fetch("https://api.provider.test/servers", {
      redirect: "manual",
      headers: { authorization: "Bearer provider-token" },
    });
    assert.equal(moved.status, 302);
    assert.equal(server.hits.length, 1);
    assert.equal(await failure(network.http.fetch("https://api.provider.test/large")), "invalid_response");
    const large = await network.http.fetch("https://api.provider.test/large", { maxBytes: 8192 });
    assert.equal((await large.text()).length, 4096);
  } finally {
    await server.close();
  }
});

test("checkTarget applies the same policy as a request without connecting", async () => {
  const privateHost = instanceNetwork(["192.168.1.20"], 1);
  await privateHost.http.checkTarget(new URL("http://loki.lan:3100"), { allowPrivate: true, allowHttp: true });
  assert.equal(
    await failure(
      privateHost.http.checkTarget(new URL("http://loki.lan:3100"), { allowPrivate: false, allowHttp: false }),
    ),
    "unreachable",
  );
  const metadata = instanceNetwork(["169.254.169.254"], 1);
  assert.equal(
    await failure(metadata.http.checkTarget(new URL("https://metadata.test"), { allowPrivate: true, allowHttp: true })),
    "address_not_allowed",
  );
  assert.equal(privateHost.connected.length + metadata.connected.length, 0);
});
