import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SETTINGS } from "@marquekey/platform/settings";
import { SIGNER_ISSUER, signerIdentity } from "../../../packages/installer/src/installer.render.ts";

const PUBLIC_IMAGES = ["server", "root"];

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CONTENT = join(REPO_ROOT, "apps/docs/content");
const ROUTE_MENTION = /`((?:(?:GET|POST|PUT|PATCH|DELETE)(?:`, `)?)*)\s*(\/v1\/[^`\s?]+)/g;
const SETTING_WITH_DEFAULT = /`([a-z][a-zA-Z]*\.[a-zA-Z.]+)` \((\d+) [a-z ]+ by default, from (\d+) to (\d+)\)/g;
const SETTING_ROW = /^\| `([a-z][a-zA-Z]*\.[a-zA-Z.]+)` \| (\d+) \| (\d+) to (\d+) \|$/gm;
const METHODS = ["get", "post", "put", "patch", "delete"];

type Operation = { "x-capability"?: string };
const openApi = JSON.parse(readFileSync(join(REPO_ROOT, "apps/cli/internal/api/openapi.json"), "utf8")) as {
  paths: Record<string, Record<string, Operation>>;
};

function contentPages(directory = CONTENT): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return contentPages(path);
    }
    return entry.name.endsWith(".md") ? [path.slice(CONTENT.length + 1, -".md".length)] : [];
  });
}

const page = (slug: string) => readFileSync(join(CONTENT, `${slug}.md`), "utf8");

function rangeOf(key: string): { default: unknown; min?: number; max?: number } | null {
  const entry = (SETTINGS as Record<string, { default: unknown; schema: { minValue?: number; maxValue?: number } }>)[
    key
  ];
  if (entry === undefined) {
    return null;
  }
  return { default: entry.default, min: entry.schema.minValue, max: entry.schema.maxValue };
}

test("a setting a page names with its default and range has that default and range", () => {
  const problems: string[] = [];
  let checked = 0;
  for (const slug of contentPages()) {
    const source = page(slug);
    for (const [, key = "", value, min, max] of [
      ...source.matchAll(SETTING_WITH_DEFAULT),
      ...source.matchAll(SETTING_ROW),
    ]) {
      const setting = rangeOf(key);
      checked += 1;
      if (setting === null) {
        problems.push(`${slug}: ${key} is not a setting`);
        continue;
      }
      const stated = [Number(value), Number(min), Number(max)];
      const actual = [setting.default, setting.min, setting.max];
      if (JSON.stringify(stated) !== JSON.stringify(actual)) {
        problems.push(`${slug}: ${key} says ${stated.join(", ")}, the catalog has ${actual.join(", ")}`);
      }
    }
  }
  assert.deepEqual(problems, []);
  assert.ok(checked >= 6);
});

test("a page that names a route of a capability names the capability", () => {
  const problems: string[] = [];
  for (const slug of contentPages()) {
    const source = page(slug);
    for (const [, prefix = "", path = ""] of source.matchAll(ROUTE_MENTION)) {
      const item = openApi.paths[path.replace(/[.,;:]+$/, "")];
      if (item === undefined) {
        continue;
      }
      const named = METHODS.filter((method) => prefix.toUpperCase().includes(method.toUpperCase()));
      for (const method of named.length > 0 ? named : Object.keys(item)) {
        const capability = item[method]?.["x-capability"];
        if (capability !== undefined && !source.includes(`\`${capability}\``)) {
          problems.push(`${slug}: ${method.toUpperCase()} ${path} needs ${capability}`);
        }
      }
    }
  }
  assert.deepEqual([...new Set(problems)], []);
});

test("the revocation guide tells chain mode to upload the list the root app signs", () => {
  const guide = page("guides/issuer-rotation-and-revocation");
  assert.match(guide, /`POST \/v1\/products\/\{id\}\/modes\/\{mode\}\/revocations`/);
  assert.match(guide, /`revocationPending: true`/);
  assert.match(guide, /`certificate_missing`/);
});

test("the auto-update errors are the ones checkUpdate throws", () => {
  const guide = page("downloads/auto-update");
  const table = guide.slice(guide.indexOf("## Errors"));
  for (const code of [
    "artifact_not_licensed",
    "artifact_integrity_failed",
    "artifact_manifest_expired",
    "invalid_document",
  ]) {
    assert.match(table, new RegExp(`\\| \`${code}\``));
  }
  assert.doesNotMatch(guide, /answers `null` when [^.]*does not match/);
  assert.match(guide, /`stale_document`/);
});

test("the HA runbook restores into a new primary with the full command", () => {
  const guide = page("self-hosting/ha");
  assert.match(guide, /marquekey-admin restore \S+ --recovery-key \S+ --replace --database-url /);
});

test("the HA runbook points the first node to the database, names the proxy setting and runs docker as root", () => {
  const guide = page("self-hosting/ha");
  assert.match(guide, /## Point the first node to the database/);
  assert.match(guide, /before you install, write `\/opt\/marquekey\/\.env`/);
  assert.match(guide, /`sudo sh marquekey\.install\.sh --domain \S+ --no-caddy`/);
  assert.match(guide, /restore it on the first node with `--database-url`/);
  assert.match(guide, /`security\.trustedProxyHops`/);
  assert.match(guide, /Open that port only to the load balancer/);
  assert.match(guide, /^DATABASE_URL=postgres:\/\/marquekey_app:/m);
  assert.match(guide, /^DATABASE_MIGRATION_URL=postgres:\/\/marquekey:/m);
  assert.deepEqual(
    [...guide.matchAll(/`([^`]*docker compose[^`]*)`/g)]
      .map((match) => match[1])
      .filter((command) => !command?.startsWith("sudo ")),
    [],
  );
});

test("the install guide names the two database URLs the installer writes and the login apart for an external database", () => {
  const guide = page("self-hosting/install");
  assert.match(guide, /`DATABASE_URL`, with the login `marquekey_app`/);
  assert.match(guide, /`DATABASE_MIGRATION_URL`, with the owner of the tables, `marquekey`/);
  assert.match(
    guide,
    /Give `DATABASE_URL` a login that does not own the tables, and put the owner in `DATABASE_MIGRATION_URL`/,
  );
  assert.match(guide, /`security\.trustedProxyHops`/);
});

test("the SDK listing guide does not promise the nightly status and lists the manifest rules", () => {
  const guide = page("sdks/list-your-sdk");
  assert.match(guide, /not working yet/);
  assert.doesNotMatch(guide, /`delistedAt`|lists it again|keeps the listing honest/);
  for (const field of ["version", "language", "repository", "maintainers", "official"]) {
    assert.match(guide, new RegExp(`- \`${field}\``));
  }
  assert.doesNotMatch(guide, /`canon`/);
});

test("the docs name only the images of the closed list of check 12", () => {
  const named = contentPages().flatMap((slug) =>
    [...page(slug).matchAll(/`(?:docker\.io\/|ghcr\.io\/)?marquekey\/([a-z0-9-]+)[^`]*`/g)]
      .map((match) => match[1] ?? "")
      .filter((name) => name !== "marquekey")
      .map((name) => `${slug}: marquekey/${name}`),
  );
  assert.deepEqual(
    named.filter((entry) => !PUBLIC_IMAGES.some((image) => entry.endsWith(`marquekey/${image}`))),
    [],
  );
});

test("the relay guide verifies the binary with the identity and issuer of the release workflow", () => {
  const guide = page("guides/air-gapped-relay");
  assert.ok(guide.includes(`--certificate-identity-regexp '${signerIdentity("marquekey/marquekey")}'`));
  assert.ok(guide.includes(`--certificate-oidc-issuer ${SIGNER_ISSUER}`));
  assert.match(guide, /sha256sum --check --ignore-missing SHA256SUMS/);
});

test("the whitelabel guide lists the five text keys and their placeholders", () => {
  const guide = page("guides/whitelabel-messages");
  const keys = readFileSync(join(REPO_ROOT, "apps/api/src/text-overrides/text-overrides.keys.ts"), "utf8");
  const sdkKeys = [...(/SDK_TEXT_KEYS = \[([^\]]*)\]/.exec(keys)?.[1] ?? "").matchAll(/"(sdk\.[A-Za-z]+)"/g)].map(
    (match) => match[1] ?? "",
  );
  assert.equal(sdkKeys.length, 5);
  for (const key of sdkKeys) {
    assert.ok(guide.includes(`\`${key}\``), key);
  }
  for (const placeholder of ["{retryAfter}", "{n}", "{graceUntil}", "{renewUrl}", "{storeUrl}"]) {
    assert.ok(guide.includes(placeholder), placeholder);
  }
  assert.doesNotMatch(guide, /Anything else is rejected/);
});

test("the sale modes page names every switch and every go live check of the API", () => {
  const guide = page("selling/sale-modes");
  const service = readFileSync(join(REPO_ROOT, "apps/api/src/store-settings/store-settings.service.ts"), "utf8");
  const switches = [...(/SWITCHES = \[([^\]]*)\]/.exec(service)?.[1] ?? "").matchAll(/"([A-Za-z]+)"/g)];
  assert.equal(switches.length, 8);
  const rows = guide.split("## Presets")[0] ?? "";
  assert.equal([...rows.matchAll(/^\| [A-Z][^|]+\| [^|]+\| [^|]+\|$/gm)].length - 1, switches.length);
  const apiDir = join(REPO_ROOT, "apps/api/src");
  const ids = readdirSync(apiDir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".go-live.ts"))
    .flatMap((name) =>
      [...readFileSync(join(apiDir, name), "utf8").matchAll(/^ {4}id: "([a-z_]+)"/gm)].map((match) => match[1] ?? ""),
    )
    .filter((id) => id !== "snippet_live");
  assert.ok(ids.includes("sale_channel") && ids.includes("meters_priced"));
  for (const id of ids) {
    assert.ok(guide.includes(`\`${id}\``) || id === "live_root" || id === "live_plan" || id === "root_backup", id);
  }
  assert.ok(guide.includes("confirmStripeEmails"));
});

test("the URL contract uses the vendor slug in the default store and portal paths", () => {
  const contract = page("selling/url-contract");
  assert.match(contract, /\/s\/\{vendorSlug\}/);
  assert.doesNotMatch(contract, /`\/s` and `\/p`/);
});

test("the CLI pages document live writes without a terminal and the JSON document of the output", () => {
  const scripting = page("cli/scripting-and-ci");
  for (const text of ["--yes", "confirmation_required", ".result.data", "`ok`", "`exitCode`", "MARQUEKEY_TOKEN"]) {
    assert.ok(scripting.includes(text), text);
  }
  assert.ok(page("cli/api-commands").includes(".result.data"));
});

test("the environment variables page lists every MARQUEKEY_ variable the CLI reads", () => {
  const listed = page("cli/environment-variables");
  const cliDir = join(REPO_ROOT, "apps/cli/internal");
  const read = new Set(
    readdirSync(cliDir, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))
      .flatMap((name) =>
        [...readFileSync(join(cliDir, name), "utf8").matchAll(/\.Env\("([A-Z_]+)"\)/g)].map((match) => match[1] ?? ""),
      ),
  );
  assert.ok(read.size >= 4);
  for (const suffix of read) {
    assert.ok(listed.includes(`| \`MARQUEKEY_${suffix}\` |`), suffix);
  }
});

test("the codegen guide exports the catalog with --out", () => {
  assert.ok(page("guides/catalog-and-codegen").includes("marquekey products catalog export --out "));
});

const RUNBOOKS = ["security/leaked-credential", "security/compromised-account"];

function authRoutes(): string[] {
  const source = readFileSync(join(REPO_ROOT, "apps/api/src/infra/auth-handler.ts"), "utf8");
  return [...(/AUTH_ROUTES = \[([^\]]*)\]/.exec(source)?.[1] ?? "").matchAll(/"((?:GET|POST) [^"]+)"/g)].map(
    (match) => match[1] ?? "",
  );
}

function adminCommands(): string[] {
  const dir = join(REPO_ROOT, "apps/api/src");
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".admin.ts"))
    .flatMap((name) =>
      [...readFileSync(join(dir, name), "utf8").matchAll(/usage: (?:"([^"]+)"|`([^`]+)`)/g)].map(
        (match) => match[1] ?? match[2] ?? "",
      ),
    );
}

test("the incident runbooks name only routes and commands that exist", () => {
  const commands = (
    JSON.parse(readFileSync(join(REPO_ROOT, "apps/cli/commands.json"), "utf8")) as {
      result: { commands: { path: string }[] };
    }
  ).result.commands.map((command) => command.path);
  const auth = authRoutes();
  const admin = adminCommands();
  assert.ok(auth.length > 10 && admin.length > 5);
  const problems: string[] = [];
  let checked = 0;
  for (const slug of RUNBOOKS) {
    const source = page(slug);
    for (const [, method = "", path = ""] of source.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) (\/v1\/[^`\s?]+)/g)) {
      checked += 1;
      if (openApi.paths[path.replace(/[.,;:]+$/, "")]?.[method.toLowerCase()] === undefined) {
        problems.push(`${slug}: ${method} ${path}`);
      }
    }
    for (const [, route = ""] of source.matchAll(/`((?:GET|POST) \/(?!v1\/)[^`]+)`/g)) {
      checked += 1;
      if (!auth.includes(route)) {
        problems.push(`${slug}: auth route ${route}`);
      }
    }
    for (const [, command = ""] of source.matchAll(/marquekey (api [a-z-]+ [a-z-]+|auth [a-z]+|events [a-z]+)/g)) {
      checked += 1;
      if (!commands.includes(command)) {
        problems.push(`${slug}: marquekey ${command}`);
      }
    }
    for (const [, command = ""] of source.matchAll(/marquekey-admin ((?:kek|user|operator|stripe)[a-z0-9 <>-]*)/g)) {
      checked += 1;
      const normalized = command
        .trim()
        .replace(/<[a-z]+>/g, "<x>")
        .replace(/^(stripe connect set) (?:test|live)$/, "$1 <x>");
      const found = admin.some((usage) => usage.replace(/<[a-z-]+>|\$\{mode\}/g, "<x>") === normalized);
      if (!found && !(normalized === "kek rotate --finish" || normalized === "kek rotate")) {
        problems.push(`${slug}: marquekey-admin ${normalized}`);
      }
    }
  }
  assert.deepEqual([...new Set(problems)], []);
  assert.ok(checked >= 40);
});
