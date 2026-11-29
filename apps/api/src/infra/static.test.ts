import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv, Deps } from "./context.ts";
import { DOCS_MOUNT } from "./docs.ts";
import type { ServedSite } from "./host-routing.ts";
import { registerHostApps, registerStatic } from "./static.ts";

let root = "";
let outside = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "marquekey-static-"));
  outside = await mkdtemp(join(tmpdir(), "marquekey-outside-"));
  await mkdir(join(root, "docs", "guides"), { recursive: true });
  await mkdir(join(root, "web", "assets"), { recursive: true });
  await writeFile(join(root, "docs", "index.html"), "<h1>docs</h1>");
  await writeFile(join(root, "docs", "guides", "index.html"), "<h1>guides</h1>");
  await writeFile(join(root, "web", "index.html"), "<div id=root></div>");
  await writeFile(join(root, "web", "assets", "main-abcdef1234.js"), "export {}");
  await writeFile(join(outside, "secret.txt"), "outside");
  await mkdir(join(root, "portal", "assets"), { recursive: true });
  await writeFile(join(root, "portal", "index.html"), "<div id=portal></div>");
  await writeFile(join(root, "portal", "assets", "main-abcdef1234.js"), "export {}");
  await mkdir(join(root, "store", "assets"), { recursive: true });
  await writeFile(join(root, "store", "index.html"), "<div id=store></div>");
  await writeFile(join(root, "store", "assets", "main-abcdef1234.js"), "export {}");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

function app() {
  const hono = new OpenAPIHono<AppEnv>();
  registerStatic(hono, [
    { ...DOCS_MOUNT, root: join(root, "docs") },
    { prefix: "/dashboard", root: join(root, "web"), fallback: "index.html" },
  ]);
  hono.notFound((c) => c.text("missing", 404));
  return hono;
}

test("the docs build is served under /docs with its index pages", async () => {
  expect(await (await app().request("/docs/")).text()).toBe("<h1>docs</h1>");
  const guides = await app().request("/docs/guides");
  expect(await guides.text()).toBe("<h1>guides</h1>");
  expect(guides.headers.get("content-type")).toContain("text/html");
  expect((await app().request("/docs/nope.json")).status).toBe(404);
});

test("docs pages without a file fall back to the docs index so deep links work", async () => {
  expect(await (await app().request("/docs/api/licenses")).text()).toBe("<h1>docs</h1>");
  expect(await (await app().request("/docs/errors/server_status.suspended")).text()).toBe("<h1>docs</h1>");
  expect((await app().request("/docs/assets/missing-abcdef1234.js")).status).toBe(404);
  expect((await app().request("/docs/content/en/missing.json")).status).toBe(404);
});

test("a missing file with a known extension is a 404 outside assets and dotted error pages still fall back", async () => {
  for (const name of [
    "app.js.map",
    "a.gif",
    "f.woff",
    "p.jpeg",
    "p.avif",
    "x.ttf",
    "x.otf",
    "x.wasm",
    "x.pdf",
    "x.WEBP",
  ]) {
    expect((await app().request(`/dashboard/${name}`)).status).toBe(404);
    expect((await app().request(`/docs/${name}`)).status).toBe(404);
  }
  expect(await (await app().request("/docs/errors/server_status.suspended")).text()).toBe("<h1>docs</h1>");
  expect(await (await app().request("/dashboard/errors/server_status.suspended")).text()).toBe("<div id=root></div>");
});

test("the dashboard falls back to its index and hashed assets are immutable", async () => {
  expect(await (await app().request("/dashboard/settings/instance")).text()).toBe("<div id=root></div>");
  const asset = await app().request("/dashboard/assets/main-abcdef1234.js");
  expect(asset.headers.get("cache-control")).toContain("immutable");
  expect((await app().request("/dashboard/assets/missing-abcdef1234.js")).status).toBe(404);
});

test("a path that leaves the root is never served", async () => {
  for (const path of ["/docs/../../etc/passwd", "/docs/%2e%2e/%2e%2e/secret.txt", "/docs/..%2fsecret.txt"]) {
    const response = await app().request(path);
    expect(await response.text()).not.toBe("outside");
  }
});

const SITE: Omit<ServedSite, "servesStore" | "portalPath"> = {
  vendorId: "ven_1",
  resellerId: null,
  productId: null,
  mode: null,
  brandId: "brd_1",
};

const SITES: Record<string, ServedSite> = {
  "store.vendor.test": { ...SITE, servesStore: true, portalPath: "/portal" },
  "shop.vendor.test": { ...SITE, servesStore: true, portalPath: null },
  "portal.vendor.test": { ...SITE, servesStore: false, portalPath: "" },
};

function hostApp() {
  const hono = new OpenAPIHono<AppEnv>();
  hono.use("*", (c, next) => {
    c.set("deps", { config: { MARQUEKEY_PUBLIC_URL: "http://localhost" } } as Deps);
    return next();
  });
  registerHostApps(
    hono,
    { portal: join(root, "portal"), store: join(root, "store") },
    async (_, hostname) => SITES[hostname] ?? null,
  );
  hono.notFound((c) => c.text("missing", 404));
  return hono;
}

const PORTAL = "<div id=portal></div>";
const STORE = "<div id=store></div>";

test("a store host without a portal domain serves the portal at /portal, and only there", async () => {
  expect(await (await hostApp().request("http://store.vendor.test/portal/")).text()).toBe(PORTAL);
  expect(await (await hostApp().request("http://store.vendor.test/portal/a/ABCD-EFGH")).text()).toBe(PORTAL);
  expect(await (await hostApp().request("http://store.vendor.test/test/portal/a/ABCD-EFGH")).text()).toBe(PORTAL);
  expect(await (await hostApp().request("http://store.vendor.test/test/acme")).text()).toBe(STORE);
  const asset = await hostApp().request("http://store.vendor.test/portal/assets/main-abcdef1234.js");
  expect(asset.headers.get("cache-control")).toContain("immutable");
  expect(await (await hostApp().request("http://store.vendor.test/portalx")).text()).toBe(STORE);
});

test("a store host serves the store at its root, under /test and its assets under /store", async () => {
  for (const path of ["/", "/acme", "/acme/buy", "/test/acme", "/sign-in"]) {
    expect(await (await hostApp().request(`http://store.vendor.test${path}`)).text()).toBe(STORE);
  }
  const asset = await hostApp().request("http://store.vendor.test/store/assets/main-abcdef1234.js");
  expect(asset.headers.get("cache-control")).toContain("immutable");
  expect((await hostApp().request("http://store.vendor.test/store/assets/missing-abcdef1234.js")).status).toBe(404);
  expect((await hostApp().request("http://store.vendor.test/robots.txt")).status).toBe(404);
  expect((await hostApp().request("http://store.vendor.test/%2e%2e/secret.txt")).status).toBe(404);
  expect(await (await hostApp().request("http://portal.vendor.test/acme")).text()).toBe(PORTAL);
  expect((await hostApp().request("http://localhost/acme")).status).toBe(404);
});

test("a store host whose brand has a portal domain leaves /portal to that domain", async () => {
  expect(await (await hostApp().request("http://shop.vendor.test/portal/")).text()).toBe(STORE);
});

test("a portal domain serves the portal at its root, unknown and public hosts serve nothing", async () => {
  expect(await (await hostApp().request("http://portal.vendor.test/")).text()).toBe(PORTAL);
  expect(await (await hostApp().request("http://portal.vendor.test/a/ABCD-EFGH")).text()).toBe(PORTAL);
  expect(await (await hostApp().request("http://portal.vendor.test/test/a/ABCD-EFGH")).text()).toBe(PORTAL);
  expect((await hostApp().request("http://portal.vendor.test/portal/assets/main-abcdef1234.js")).status).toBe(200);
  expect((await hostApp().request("http://portal.vendor.test/v1/portal/licenses")).status).toBe(404);
  expect((await hostApp().request("http://other.vendor.test/portal/")).status).toBe(404);
  expect((await hostApp().request("http://localhost/portal/")).status).toBe(404);
});

test("the root of the public host redirects to the dashboard, and the root of other hosts does not", async () => {
  const home = await hostApp().request("http://localhost/");
  expect(home.status).toBe(302);
  expect(home.headers.get("location")).toBe("/dashboard/");
  expect(await (await hostApp().request("http://store.vendor.test/")).text()).toBe(STORE);
  expect((await hostApp().request("http://other.vendor.test/")).status).toBe(404);
});

function publicApp() {
  const hono = new OpenAPIHono<AppEnv>();
  hono.use("*", (c, next) => {
    c.set("deps", { config: { MARQUEKEY_PUBLIC_URL: "http://localhost" } } as Deps);
    return next();
  });
  const site = { ...SITE, brandId: null, servesStore: true, portalPath: null };
  const sites: Record<string, ServedSite> = {
    "localhost/acme": { ...site, publicSlug: "acme" },
    "localhost/globex": { ...site, vendorId: "ven_2", publicSlug: "globex" },
  };
  registerHostApps(
    hono,
    { portal: join(root, "public-portal"), store: join(root, "public-store") },
    async (_, hostname) => sites[hostname] ?? null,
  );
  hono.notFound((c) => c.text("missing", 404));
  return hono;
}

const PUBLIC_PAGE = '<html><head><link rel="stylesheet" href="/brand/theme.css" /></head><body>APP</body></html>';

test("the public host serves the store of each vendor under /s and its portal under /p, with the site root in the page", async () => {
  for (const app of ["store", "portal"]) {
    await mkdir(join(root, `public-${app}`, "assets"), { recursive: true });
    await writeFile(join(root, `public-${app}`, "index.html"), PUBLIC_PAGE.replace("APP", app));
    await writeFile(join(root, `public-${app}`, "assets", "main-abcdef1234.js"), app);
  }
  const page = async (path: string) => {
    const response = await publicApp().request(`http://localhost${path}`);
    return { status: response.status, text: await response.text() };
  };
  const cases = [
    ["/s/acme", "store", "/s/acme"],
    ["/s/acme/server/buy", "store", "/s/acme"],
    ["/test/s/acme/server", "store", "/test/s/acme"],
    ["/p/acme/server/licenses/lic_1", "portal", "/p/acme"],
    ["/test/p/globex/a/ABCD-EFGH", "portal", "/test/p/globex"],
  ] as const;
  for (const [path, app, siteRoot] of cases) {
    const served = await page(path);
    expect(served.status).toBe(200);
    expect(served.text).toContain(`<body>${app}</body>`);
    expect(served.text).toContain(`<meta name="site-root" content="${siteRoot}">`);
    expect(served.text).toContain(`href="${siteRoot}/brand/theme.css"`);
  }
  expect((await page("/store/assets/main-abcdef1234.js")).text).toBe("store");
  expect((await page("/portal/assets/main-abcdef1234.js")).text).toBe("portal");
  for (const path of [
    "/s/initech",
    "/p/initech/x",
    "/s",
    "/s/acme%2f..",
    "/test/s/Acme",
    "/acme",
    "/portal/",
    "/store/",
  ]) {
    expect((await page(path)).status).toBe(404);
  }
  expect((await page("/s/acme/missing-abcdef1234.js")).status).toBe(404);
});
