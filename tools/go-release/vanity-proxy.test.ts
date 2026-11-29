import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startVanityProxy, vanityMeta } from "./vanity-proxy.ts";

const REPOSITORY = "https://github.com/marquekey/marquekey";

describe("the go-import meta of marquekey.com/go", () => {
  test("the root module has four fields with the subdirectory", () => {
    expect(vanityMeta("/go", REPOSITORY)).toContain(
      `<meta name="go-import" content="marquekey.com/go git ${REPOSITORY} packages/sdk-go">`,
    );
  });

  test("the format module has its own prefix and subdirectory", () => {
    expect(vanityMeta("/go/format", REPOSITORY)).toContain(
      `content="marquekey.com/go/format git ${REPOSITORY} packages/sdk-go/format"`,
    );
  });

  test("other paths have no meta", () => {
    expect(vanityMeta("/docs", REPOSITORY)).toBeNull();
  });
});

describe("the stand-in answers by host", () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    server = await startVanityProxy({ port: 0, repository: REPOSITORY });
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => server.close());

  test("serves the meta for marquekey.com only", async () => {
    const hit = await fetch(`http://127.0.0.1:${port}/go?go-get=1`, { headers: { host: "marquekey.com" } });
    expect(hit.status).toBe(200);
    expect(await hit.text()).toContain("marquekey.com/go git");
    const miss = await fetch(`http://127.0.0.1:${port}/go?go-get=1`, { headers: { host: "example.com" } });
    expect(miss.status).toBe(404);
  });
});

describe("in front of the site image", () => {
  let upstream: Server;
  let server: Server;
  let port: number;

  beforeAll(async () => {
    upstream = createServer((request, response) => {
      const pathname = new URL(request.url ?? "/", "http://marquekey.com").pathname;
      if (pathname === "/") {
        response.writeHead(302, { location: "https://docs.marquekey.com/" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end(vanityMeta(pathname, REPOSITORY) ?? "missing");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as AddressInfo).port;
    server = await startVanityProxy({ port: 0, repository: REPOSITORY, upstream: `http://127.0.0.1:${upstreamPort}` });
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
    upstream.close();
  });

  test("passes the meta of the image through and turns a redirect off marquekey.com into a page without meta", async () => {
    const meta = await fetch(`http://127.0.0.1:${port}/go?go-get=1`, { headers: { host: "marquekey.com" } });
    expect(await meta.text()).toContain("marquekey.com/go git");
    const root = await fetch(`http://127.0.0.1:${port}/?go-get=1`, { headers: { host: "marquekey.com" } });
    expect(root.status).toBe(200);
    expect(await root.text()).not.toContain("go-import");
  });
});
