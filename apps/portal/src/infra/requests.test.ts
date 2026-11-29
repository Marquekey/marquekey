import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import "./testing.tsx";

const { api } = await import("./api.ts");
const { brandQuery, prefetchChangePage, prefetchLicensePage } = await import("./queries.ts");
const { downloadText } = await import("./download.ts");
const { CAMERA_MAX_SIDE, framePixels } = await import("../offline/offline.image.ts");

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

test("every request says it comes from the portal", async () => {
  let headers: Record<string, string> = {};
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    headers = init?.headers as Record<string, string>;
    return Response.json({});
  }) as typeof fetch;
  await api("GET", "/v1/store/me");
  assert.equal(headers["x-store-surface"], "portal");
});

test("the brand of a product page asks for the texts of that product, the rest for the vendor's", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    return Response.json({ texts: {} });
  }) as typeof fetch;
  const client = new QueryClient();
  await client.fetchQuery(brandQuery("orbit app"));
  await client.fetchQuery(brandQuery(null));
  assert.ok(urls[0]?.endsWith("/v1/public/brand?product=orbit%20app"));
  assert.ok(urls[1]?.endsWith("/v1/public/brand"));
});

test("the license page asks for the license, its instances, its change options and its usage together, without the trials", async () => {
  const urls: string[] = [];
  const release: (() => void)[] = [];
  globalThis.fetch = ((url: string) => {
    urls.push(url);
    return new Promise<Response>((resolve) => {
      release.push(() => resolve(Response.json({ data: [], nextCursor: null })));
    });
  }) as typeof fetch;
  const pending = prefetchLicensePage(new QueryClient(), "lic_1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(urls.length, 4);
  assert.ok(!urls.some((url) => url.endsWith("/v1/store/trials")));
  assert.ok(urls.some((url) => url.endsWith("/v1/portal/licenses/lic_1/usage")));
  assert.ok(urls.some((url) => url.endsWith("/v1/portal/licenses/lic_1/change-options")));
  for (const resolve of release) {
    resolve();
  }
  await pending;
});

test("Change plan prefetches only the license and its change options", async () => {
  const asked: unknown[] = [];
  const client = { prefetchQuery: async (options: { queryKey: unknown }) => asked.push(options.queryKey) };
  await prefetchChangePage(client as never, "lic_1");
  assert.deepEqual(
    asked.map((key) => (key as unknown[])[0]),
    ["license", "change-options"],
  );
});

test("the object URL of a download is released after the click, not in the same tick", async () => {
  const revoked: string[] = [];
  const realRevoke = URL.revokeObjectURL;
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  const realDocument = globalThis.document;
  const link = { href: "", download: "", click() {}, remove() {} };
  Object.defineProperty(globalThis, "document", {
    value: { createElement: () => link, body: { append() {} }, querySelector: () => null },
    configurable: true,
    writable: true,
  });
  try {
    downloadText("a.mkb", "text");
    assert.equal(revoked.length, 0);
  } finally {
    URL.revokeObjectURL = realRevoke;
    Object.defineProperty(globalThis, "document", { value: realDocument, configurable: true, writable: true });
  }
});

test("a camera frame is scaled down before the QR reader sees it", () => {
  const drawn = { width: 0, height: 0 };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      drawImage() {},
      getImageData: (_x: number, _y: number, width: number, height: number) => {
        drawn.width = width;
        drawn.height = height;
        return { data: new Uint8ClampedArray(0), width, height };
      },
    }),
  };
  framePixels({ videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement, canvas as unknown as HTMLCanvasElement);
  assert.equal(Math.max(drawn.width, drawn.height), CAMERA_MAX_SIDE);
});
