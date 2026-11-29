import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AUTHZ_MATRIX } from "../../infra/authz.registry.ts";
import type { Deps } from "../../infra/context.ts";
import { ROUTE_MODULES } from "../../infra/routes.registry.ts";
import { serveHttp } from "../../infra/runtime/server.ts";
import { useHarness } from "../../infra/testing.ts";
import { startMarquekeyIssuer } from "../../license/license.test-lab.ts";
import { type Setup, withRoot } from "../../trust/testing/trust.fixtures.ts";

async function freePort(): Promise<number> {
  const probe = serveHttp(() => new Response(), { port: 0, hostname: "127.0.0.1", trustedProxyHops: 0 });
  const port = Number(probe.port);
  await probe.stop();
  return port;
}

const PORT = await freePort();
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const CLI_DIR = resolve(import.meta.dir, "../../../../cli");
const HAS_GO = spawnSync("go", ["version"]).status === 0;

const harness = useHarness("distribution_cli", ROUTE_MODULES, { publicUrl: SERVER_URL });

const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>';
const BRAND = { productName: "Example Platform", colors: { primary: "#2563eb" } };
const BRAND_SCHEMA = {
  type: "object",
  required: ["productName", "colors"],
  additionalProperties: false,
  properties: {
    productName: { type: "string", minLength: 1 },
    colors: {
      type: "object",
      required: ["primary"],
      properties: { primary: { type: "string", pattern: "^#[0-9a-f]{6}$" } },
    },
  },
};
const ASSET_SLOTS = { favicon: { required: true, types: ["svg", "png"], maxWidth: 256, maxHeight: 256 } };

let scratch = "";
let cli = "";
let server: ReturnType<typeof serveHttp> | undefined;
let current: (request: Request) => Response | Promise<Response> = (request) => harness.app.request(request);

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "marquekey-brand-cli-"));
  if (HAS_GO) {
    cli = join(scratch, "marquekey");
    const built = spawnSync("go", ["build", "-o", cli, "./cmd/marquekey"], { cwd: CLI_DIR, encoding: "utf8" });
    expect(built.stderr).toBe("");
  }
  server = serveHttp((request) => current(request), { port: PORT, hostname: "127.0.0.1", trustedProxyHops: 0 });
});

afterAll(async () => {
  current = (request) => harness.app.request(request);
  await server?.stop();
  await rm(scratch, { recursive: true, force: true });
});

async function brandedSetup() {
  const setup = await withRoot(harness);
  const schema = await harness.request(setup.owner, "POST", "/v1/distribution/schemas", {
    productId: setup.scope.productId,
    schema: BRAND_SCHEMA,
    assetSlots: ASSET_SLOTS,
  });
  expect(schema.status).toBe(201);
  const issuer = await harness.request(setup.owner, "POST", "/v1/distribution/issuers", {
    productId: setup.scope.productId,
  });
  expect(issuer.status).toBe(201);
  const brand = await harness.request(setup.owner, "POST", "/v1/distribution/brands", {
    productId: setup.scope.productId,
    name: "Example",
    brand: BRAND,
    assets: { favicon: { data: Buffer.from(FAVICON).toString("base64") } },
  });
  expect(brand.status).toBe(201);
  return { setup, brandId: (brand.json as { id: string }).id };
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(setup: Setup, args: string[]): Promise<Run> {
  const credential = await harness.credentialHeaders({ ...setup.owner, credential: "api_key" });
  const token = (credential.authorization ?? "").replace("Bearer ", "");
  const home = join(scratch, "home");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    XDG_DATA_HOME: join(home, "data"),
    NO_COLOR: "1",
    MARQUEKEY_URL: SERVER_URL,
    MARQUEKEY_TOKEN: token,
  };
  return new Promise((done) => {
    const child = spawn(cli, args, { env, cwd: scratch, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
  });
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

describe.skipIf(!HAS_GO)("marquekey brand sign against the real server", () => {
  test("with resellers.brands it signs and writes the zip of the bundle and its assets", async () => {
    const { setup, brandId } = await brandedSetup();
    const out = join(scratch, "with.zip");
    const run = await runCli(setup, ["brand", "sign", brandId, "--out", out, "--json"]);
    expect([run.code, run.stderr]).toEqual([0, run.stderr]);
    const result = JSON.parse(run.stdout) as { result: { brandId: string; version: number; out: string } };
    expect(result.result).toMatchObject({ brandId, version: 1, out });
    const zip = await readFile(out);
    expect(zip.subarray(0, 2).toString()).toBe("PK");
    const bundle = spawnSync("unzip", ["-p", out, "brand.bundle"], { encoding: "utf8" }).stdout;
    expect(bundle.split("~")).toHaveLength(3);
    expect(zip.toString("latin1")).toContain("favicon");
  });

  test("without resellers.brands the command fails with feature_not_licensed and writes nothing", async () => {
    const { setup, brandId } = await brandedSetup();
    const marquekey = await startMarquekeyIssuer(harness.clock.now);
    try {
      const deps: Deps = { ...harness.deps, marquekeyPublicKeys: [marquekey.publicKey] };
      const gated = harness.withRoutes(ROUTE_MODULES, AUTHZ_MATRIX, deps);
      current = (request) => gated.app.request(request);
      const out = join(scratch, "without.zip");
      const run = await runCli(setup, ["brand", "sign", brandId, "--out", out, "--json"]);
      expect(run.code).not.toBe(0);
      expect(`${run.stdout}${run.stderr}`).toContain("feature_not_licensed");
      expect(await exists(out)).toBe(false);
    } finally {
      current = (request) => harness.app.request(request);
      await marquekey.close();
    }
  });
});
