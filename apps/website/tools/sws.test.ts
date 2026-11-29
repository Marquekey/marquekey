import { expect, test } from "bun:test";
import { GO_MODULES, goImportPage } from "./go-import.ts";
import { CONTENT_SECURITY_POLICY, renderSwsConfig, routesFromHtml } from "./sws.ts";

const SPEC_CSP =
  "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

test("the CSP is the one of the spec: Turnstile for scripts and frames, same origin for fetch, nothing inline", () => {
  expect(CONTENT_SECURITY_POLICY).toBe(SPEC_CSP);
  expect(CONTENT_SECURITY_POLICY).not.toContain("unsafe-");
});

test("the generated config sends the headers everywhere, caches hashed assets and rewrites every page", () => {
  const routes = routesFromHtml(["/index.html", "/404.html", "/sponsors.html", "/es.html", "/es/sponsors.html"]);
  expect(routes).toEqual(["/es", "/es/sponsors", "/sponsors"]);
  const config = renderSwsConfig(routes);
  const all = config.split("[[advanced.headers]]")[1] ?? "";
  expect(all).toContain('source = "**"');
  expect(all).toContain(`Content-Security-Policy = ${JSON.stringify(SPEC_CSP)}`);
  expect(all).toContain('X-Frame-Options = "DENY"');
  expect(all).toContain('Strict-Transport-Security = "max-age=31536000; includeSubDomains"');
  expect(config).toContain(
    'source = "/_assets/**"\n\n[advanced.headers.headers]\nCache-Control = "public, max-age=31536000, immutable"',
  );
  for (const route of routes) {
    expect(config).toContain(`source = "${route}"\ndestination = "${route}.html"`);
    expect(config).toContain(`source = "${route}/"\ndestination = "${route}"\nkind = 301`);
  }
  expect(config).toContain('page404 = "/public/404.html"');
});

test("the installer host get.marquekey.com redirects to the latest release before any rewrite", () => {
  const config = renderSwsConfig(["/sponsors"]);
  const latest = "https://github.com/marquekey/marquekey/releases/latest/download";
  const redirect = (source: string, destination: string) =>
    `[[advanced.redirects]]\nhost = "get.marquekey.com"\nsource = ${JSON.stringify(source)}\ndestination = ${JSON.stringify(destination)}\nkind = 302\n`;
  for (const block of [
    redirect("/", `${latest}/install.sh`),
    redirect("/install.sh", `${latest}/install.sh`),
    redirect("/install.sh.bundle", `${latest}/install.sh.bundle`),
    redirect("/**", "https://marquekey.com/"),
  ]) {
    expect(config).toContain(block);
  }
  expect(config.indexOf('source = "/**"')).toBeGreaterThan(config.indexOf('source = "/install.sh.bundle"'));
  const installer = config
    .split("[[advanced.redirects]]")
    .filter((block) => block.includes('host = "get.marquekey.com"'));
});

test("marquekey.com serves the go-import pages for /go and /go/format", () => {
  const config = renderSwsConfig(routesFromHtml(["/index.html", "/go.html", "/go/format.html"]));
  expect(config).not.toContain('source = "{/go,/go/**,/go.html}"');
  const order = ['source = "/go/format"\n', 'source = "/go/format/**"', 'source = "/go/**"'].map((block) =>
    config.indexOf(block),
  );
  expect(order.every((index) => index > 0)).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("each go-import page has the four-field meta and go-source of its module", () => {
  const root = goImportPage("marquekey.com/go", "packages/sdk-go", "https://github.com/marquekey/marquekey");
  expect(root).toContain(
    '<meta name="go-import" content="marquekey.com/go git https://github.com/marquekey/marquekey packages/sdk-go">',
  );
  expect(root).toContain(
    '<meta name="go-source" content="marquekey.com/go https://github.com/marquekey/marquekey/tree/main/packages/sdk-go ',
  );
  expect(GO_MODULES.map(({ module, directory }) => `${module} ${directory}`)).toEqual([
    "marquekey.com/go packages/sdk-go",
    "marquekey.com/go/format packages/sdk-go/format",
  ]);
});
