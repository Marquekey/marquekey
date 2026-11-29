import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { INSTALLER_HOST, SITE_ORIGIN, siteConfig } from "../src/infra/site.config.ts";
import { writeGoImportPages } from "./go-import.ts";

const HUBSPOT_FORMS_ORIGIN = "https://api.hsforms.com";

export const CONTENT_SECURITY_POLICY = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; manifest-src 'self'; connect-src 'self' ${HUBSPOT_FORMS_ORIGIN}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": CONTENT_SECURITY_POLICY,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-cache",
};

const LATEST_RELEASE = `${siteConfig.repoUrl}/releases/latest/download`;
const TAGGED_RELEASE = `${siteConfig.repoUrl}/releases/download`;

export const UPDATES_PATH = "/releases";

export const INSTALLER_REDIRECTS: readonly (readonly [string, string])[] = [
  ["/", `${LATEST_RELEASE}/install.sh`],
  ["/install.sh", `${LATEST_RELEASE}/install.sh`],
  ["/install.sh.bundle", `${LATEST_RELEASE}/install.sh.bundle`],
  [`${UPDATES_PATH}/release-manifest.json`, `${LATEST_RELEASE}/release-manifest.json`],
  [`${UPDATES_PATH}/release-manifest.json.sigstore.json`, `${LATEST_RELEASE}/release-manifest.json.sigstore.json`],
  [`${UPDATES_PATH}/{*}/install.sh`, `${TAGGED_RELEASE}/v$1/install.sh`],
  [`${UPDATES_PATH}/{*}/install.sh.sigstore.json`, `${TAGGED_RELEASE}/v$1/install.sh.sigstore.json`],
  ["/**", `${SITE_ORIGIN}/`],
];

export const GO_IMPORT_REWRITES: readonly (readonly [string, string])[] = [
  ["/go/format/**", "/go/format.html"],
  ["/go/**", "/go.html"],
];

const IMMUTABLE = { "Cache-Control": "public, max-age=31536000, immutable" };

function headerBlock(source: string, headers: Record<string, string>): string {
  const lines = Object.entries(headers).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
  return `[[advanced.headers]]\nsource = ${JSON.stringify(source)}\n\n[advanced.headers.headers]\n${lines.join("\n")}\n`;
}

export function routesFromHtml(files: readonly string[]): string[] {
  return files
    .filter((file) => file !== "/index.html" && file !== "/404.html")
    .map((file) => file.slice(0, -".html".length))
    .sort();
}

export function listHtml(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith(".html"))
    .map((entry) => `/${entry.replaceAll("\\", "/")}`)
    .sort();
}

export function renderSwsConfig(routes: readonly string[]): string {
  const blocks = [
    `[general]
host = "0.0.0.0"
port = 8080
root = "/public"
directory-listing = false
ignore-hidden-files = false
compression = true
cache-control-headers = false
health = false
log-level = "info"
log-remote-address = false
log-forwarded-for = false
page404 = "/public/404.html"
redirect-trailing-slash = false

[advanced]
`,
    headerBlock("**", SECURITY_HEADERS),
    headerBlock("/_assets/**", IMMUTABLE),
    headerBlock("/favicon.v*.svg", IMMUTABLE),
    headerBlock("/og/**", { "Cache-Control": "public, max-age=3600" }),
  ];
  for (const [source, destination] of INSTALLER_REDIRECTS) {
    blocks.push(
      `[[advanced.redirects]]\nhost = ${JSON.stringify(INSTALLER_HOST)}\nsource = ${JSON.stringify(source)}\ndestination = ${JSON.stringify(destination)}\nkind = 302\n`,
    );
  }
  for (const route of routes) {
    blocks.push(
      `[[advanced.rewrites]]\nsource = ${JSON.stringify(route)}\ndestination = ${JSON.stringify(`${route}.html`)}\n`,
    );
  }
  for (const [source, destination] of GO_IMPORT_REWRITES) {
    blocks.push(
      `[[advanced.rewrites]]\nsource = ${JSON.stringify(source)}\ndestination = ${JSON.stringify(destination)}\n`,
    );
  }
  for (const route of routes) {
    blocks.push(
      `[[advanced.redirects]]\nsource = ${JSON.stringify(`${route}/`)}\ndestination = ${JSON.stringify(route)}\nkind = 301\n`,
    );
  }
  return blocks.join("\n");
}

if (import.meta.main) {
  const [distArg = "dist", outArg = "dist-config/sws.toml"] = process.argv.slice(2);
  const out = resolve(outArg);
  writeGoImportPages(resolve(distArg), siteConfig.repoUrl);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, renderSwsConfig(routesFromHtml(listHtml(resolve(distArg)))));
  console.log(`wrote ${out}`);
}
