import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { siteConfig } from "../src/infra/site.config.ts";
import { writeGoImportPages } from "./go-import.ts";
import { CONTENT_SECURITY_POLICY, listHtml, renderSwsConfig, routesFromHtml } from "./sws.ts";

const APP_ROOT = resolve(import.meta.dirname, "..");
const SWS_IMAGE =
  "ghcr.io/static-web-server/static-web-server:2.44.0@sha256:2c1a7c3e0feaea5859307403b74e1c575f3ec1499094fc077344173d11abaae2";
const SALES_MAILTO = 'href="mailto:sales@marquekey.com"';

let outDir = "";
let pages: { path: string; html: string }[] = [];

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), "marquekey-site-"));
  const result = spawnSync("bun", ["run", "astro", "build", "--outDir", outDir], {
    cwd: APP_ROOT,
    env: { ...process.env, PUBLIC_HUBSPOT_PORTAL_ID: "12345678", PUBLIC_HUBSPOT_FORM_ID: "form-id" },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`astro build failed:\n${result.stdout}\n${result.stderr}`);
  }
  pages = listHtml(outDir).map((path) => ({ path, html: readFileSync(join(outDir, path), "utf8") }));
}, 240_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

function anchors(html: string): string[] {
  return [...html.matchAll(/<(a|button)\b[^>]*>[\s\S]*?<\/\1>/g)].map((match) => match[0]);
}

describe("the built site", () => {
  test("every page renders the dialog once with the form ids and the sales email", () => {
    expect(pages.length).toBeGreaterThan(5);
    for (const page of pages) {
      const dialogs = page.html.match(/<dialog[^>]*id="contact-sales"[^>]*>/g) ?? [];
      expect(dialogs, page.path).toHaveLength(1);
      expect(dialogs[0]).toContain('aria-labelledby="contact-sales-title"');
      expect(dialogs[0]).toContain('data-hubspot-portal-id="12345678"');
      expect(dialogs[0]).toContain('data-hubspot-form-id="form-id"');
      expect(dialogs[0]).toContain('data-sales-email="sales@marquekey.com"');
      expect(page.html).toContain('id="contact-sales-title"');
    }
  });

  test("every link to the sales email and every Contact sales text opens the dialog", () => {
    const texts =
      /Contact sales|Talk to sales|Contactar a ventas|Habla con ventas|Hablar con ventas|Falar com vendas|Fale com vendas/;
    let found = 0;
    for (const page of pages) {
      for (const element of anchors(page.html)) {
        const isSales = element.includes(SALES_MAILTO) || texts.test(element.replace(/<[^>]+>/g, ""));
        if (!isSales || element.includes("data-contact-sales-close")) {
          continue;
        }
        found += 1;
        expect(element, page.path).toMatch(/data-contact-sales="[a-z0-9-]+"/);
        expect(element, page.path).toContain(SALES_MAILTO);
      }
    }
    expect(found).toBeGreaterThan(pages.length);
  });

  test("each button has the action id of the spec and its interest", () => {
    const home = pages.find((page) => page.path === "/index.html")?.html ?? "";
    const sponsors = pages.find((page) => page.path === "/sponsors.html")?.html ?? "";
    expect(home).toContain('data-contact-sales="footer"');
    expect(home).toMatch(/data-contact-sales="pricing-custom" data-contact-sales-interest="self-hosted-enterprise"/);
    expect(home).toMatch(
      /data-contact-sales="revenue-enterprise" data-contact-sales-interest="self-hosted-enterprise"/,
    );
    expect(sponsors).toMatch(
      /data-contact-sales="sponsors-support" data-contact-sales-interest="self-hosted-enterprise"/,
    );
  });

  test("no page has an inline executable script", () => {
    for (const page of pages) {
      for (const match of page.html.matchAll(/<script\b([^>]*)>/g)) {
        const attributes = match[1] ?? "";
        if (attributes.includes('type="application/ld+json"')) {
          continue;
        }
        expect(attributes, page.path).toMatch(/\bsrc="/);
      }
    }
  });

  test("the honeypot is hidden from people and from screen readers", () => {
    const home = pages.find((page) => page.path === "/index.html")?.html ?? "";
    const honeypot = home.match(/<div aria-hidden="true"[^>]*>\s*<label for="cs-website"[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(honeypot).toContain('name="website"');
    expect(honeypot).toContain('tabindex="-1"');
    expect(honeypot).toContain('autocomplete="off"');
  });
});

const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

describe.skipIf(!hasDocker)("headers against the pinned static-web-server", () => {
  let name = "";
  let origin = "";
  let configDir = "";

  beforeAll(async () => {
    configDir = mkdtempSync(join(tmpdir(), "marquekey-sws-"));
    writeGoImportPages(outDir, siteConfig.repoUrl);
    writeFileSync(join(configDir, "sws.toml"), renderSwsConfig(routesFromHtml(listHtml(outDir))));
    name = `marquekey-site-headers-${process.pid}`;
    const run = spawnSync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        name,
        "-p",
        "127.0.0.1::8080",
        "-e",
        "SERVER_CONFIG_FILE=/etc/sws/sws.toml",
        "-v",
        `${outDir}:/public:ro`,
        "-v",
        `${configDir}:/etc/sws:ro`,
        SWS_IMAGE,
      ],
      { encoding: "utf8" },
    );
    if (run.status !== 0) {
      throw new Error(run.stderr);
    }
    const port = spawnSync("docker", ["port", name, "8080"], { encoding: "utf8" }).stdout.trim().split(":").pop();
    origin = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const ready = await fetch(`${origin}/`).then(
        () => true,
        () => false,
      );
      if (ready) {
        return;
      }
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error("static-web-server did not start");
  }, 120_000);

  afterAll(() => {
    spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
    rmSync(configDir, { recursive: true, force: true });
  });

  test("pages answer 200 with the CSP that allows the sales form endpoint", async () => {
    for (const path of ["/", "/sponsors", "/es/sponsors", "/pt-br"]) {
      const response = await fetch(`${origin}${path}`, { redirect: "manual" });
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect((await fetch(`${origin}/sponsors/`, { redirect: "manual" })).status).toBe(301);
    expect((await fetch(`${origin}/missing`)).status).toBe(404);
  });

  test("the installer host redirects to the assets of the latest release and the rest to the site", async () => {
    const latest = "https://github.com/marquekey/marquekey/releases/latest/download";
    const expected: Record<string, string> = {
      "/": `${latest}/install.sh`,
      "/install.sh": `${latest}/install.sh`,
      "/install.sh.bundle": `${latest}/install.sh.bundle`,
      "/sponsors": "https://marquekey.com/",
      "/missing": "https://marquekey.com/",
    };
    for (const [path, location] of Object.entries(expected)) {
      const response = await fetch(`${origin}${path}`, { redirect: "manual", headers: { Host: "get.marquekey.com" } });
      expect(response.status, path).toBe(302);
      expect(response.headers.get("location"), path).toBe(location);
    }
    const site = await fetch(`${origin}/`, { redirect: "manual", headers: { Host: "marquekey.com" } });
    expect(site.status).toBe(200);
    expect(site.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
  });

  test("marquekey.com serves the go-import meta of /go and /go/format", async () => {
    const site = (path: string) =>
      fetch(`${origin}${path}`, { redirect: "manual", headers: { Host: "marquekey.com" } });
    for (const path of ["/go?go-get=1", "/go/format?go-get=1", "/go/internal/x?go-get=1"]) {
      const response = await site(path);
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toContain('<meta name="go-import" content="marquekey.com/go');
    }
    expect(await (await site("/go/format?go-get=1")).text()).toContain("marquekey.com/go/format git");
  });
});
