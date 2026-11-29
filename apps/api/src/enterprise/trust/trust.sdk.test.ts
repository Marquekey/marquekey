import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { activations } from "@marquekey/db/activations";
import { ISSUER_TYP, LICENSE_TYP } from "@marquekey/format/schemas";
import { parseBundle, parseCompactJws } from "@marquekey/format/sign";
import { numericDate } from "@marquekey/platform/time";
import { rootKidOf } from "@marquekey/root-signing";
import { Marquekey, MarquekeyError } from "@marquekey/sdk";
import { eq } from "drizzle-orm";
import { activationFixtures, type Licensed } from "../../activations/testing/activations.fixtures.ts";
import { serveHttp } from "../../infra/runtime/server.ts";
import { useHarness } from "../../infra/testing.ts";

async function freePort(): Promise<number> {
  const probe = serveHttp(() => new Response(), { port: 0, hostname: "127.0.0.1", trustedProxyHops: 0 });
  const port = Number(probe.port);
  await probe.stop();
  return port;
}

const PORT = await freePort();
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const SDK_GO_DIR = resolve(import.meta.dir, "../../../../../packages/sdk-go");
const HAS_GO = spawnSync("go", ["version"]).status === 0;
const OLD = "1.4.0";
const NEW = "2.0.0";
const TEST_TIMEOUT_MS = 120_000;

const harness = useHarness("trust_sdk", undefined, { publicUrl: SERVER_URL });
const fixtures = activationFixtures(harness);

interface Outcome {
  state?: string;
  code?: string;
}

interface Build {
  roots: string[];
  version?: string;
}

interface Target extends Build {
  server: string;
  product: string;
  dir: string;
}

interface Client {
  activate(key: string): Promise<Outcome>;
  refresh(): Promise<Outcome>;
}

interface Root {
  id: string;
  publicKey: string;
}

interface Adoption {
  roots: { rootId: string; total: number; adopted: number; withoutVersion: number }[];
}

let goDriver = "";
let scratch = "";
let directories = 0;
let server: ReturnType<typeof serveHttp> | undefined;

function tsClient(target: Target): Client {
  const options = {
    product: target.product,
    publicKey: target.roots,
    server: target.server,
    storage: Marquekey.fileStorage(target.dir),
    autoRefresh: false,
    timeoutMs: 2_000,
    clock: () => harness.clock.now().getTime(),
    ...(target.version === undefined ? {} : { version: target.version }),
  };
  const using = async (use: (license: Awaited<ReturnType<typeof Marquekey.load>>) => Promise<unknown>) => {
    const license = await Marquekey.load(options);
    try {
      await use(license);
      return { state: license.state };
    } catch (error) {
      if (error instanceof MarquekeyError) {
        return { code: error.code };
      }
      throw error;
    } finally {
      license.close();
    }
  };
  return {
    activate: (key) => using((license) => license.activate(key)),
    refresh: () => using((license) => license.refresh()),
  };
}

async function goRun(target: Target, command: Record<string, unknown>): Promise<Outcome> {
  const input = { ...target, ...command, now: numericDate(harness.clock.now()) };
  const child = spawn(goDriver, [JSON.stringify(input)], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (chunk: Buffer) => {
    text += chunk.toString();
  });
  await new Promise((done) => child.on("close", done));
  const { state, code } = JSON.parse(text) as Outcome;
  return { ...(state === undefined ? {} : { state }), ...(code === undefined ? {} : { code }) };
}

function goClient(target: Target): Client {
  return {
    activate: (key) => goRun(target, { op: "activate", key }),
    refresh: () => goRun(target, { op: "refresh" }),
  };
}

const SDKS = [
  { name: "TypeScript", open: tsClient, runs: true },
  { name: "Go", open: goClient, runs: HAS_GO },
];

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "marquekey-trust-sdk-"));
  if (HAS_GO) {
    goDriver = join(scratch, "sales");
    const built = spawnSync("go", ["build", "-o", goDriver, "./testdata/sales"], { cwd: SDK_GO_DIR, encoding: "utf8" });
    expect(built.stderr).toBe("");
  }
  server = serveHttp((request) => harness.app.request(request), {
    port: PORT,
    hostname: "127.0.0.1",
    trustedProxyHops: 0,
  });
});

afterAll(async () => {
  await server?.stop();
  await rm(scratch, { recursive: true, force: true });
});

function rootsPath(setup: Licensed) {
  return `/v1/products/${setup.scope.productId}/roots`;
}

function machine(setup: Licensed, build: Build, open: (target: Target) => Client): Client {
  directories += 1;
  const dir = join(scratch, `instance-${directories}`);
  return open({ server: SERVER_URL, product: setup.scope.productId, dir, ...build });
}

async function activationRows(setup: Licensed) {
  const rows = await harness.db.select().from(activations).where(eq(activations.licenseId, setup.license.id));
  return rows.sort((a, b) => a.firstSeenAt.getTime() - b.firstSeenAt.getTime() || a.id.localeCompare(b.id));
}

function issuerRootOf(bundle: string | null) {
  const { certificate } = parseBundle(bundle ?? "", LICENSE_TYP);
  return parseCompactJws(certificate, ISSUER_TYP).payload.iss;
}

async function adoptionOf(setup: Licensed, rootId: string) {
  const reply = await harness.request(setup.owner, "GET", `${rootsPath(setup)}/adoption`);
  expect(reply.status).toBe(200);
  return (reply.json as Adoption).roots.find((root) => root.rootId === rootId);
}

function advance(seconds: number) {
  harness.clock.advance(seconds * 1000);
}

describe.each(SDKS)("the SDK in $name reports the product version in a root rotation (07 5.5)", ({ open, runs }) => {
  test.if(runs)(
    "the version is stored, adoption rises, and each build gets the certificate of the root it knows",
    async () => {
      const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
      const oldRoot = setup.publicKey;
      const added = await harness.request(setup.owner, "POST", rootsPath(setup), { minVersion: NEW });
      expect([added.status, added.text]).toEqual([201, added.text]);
      const newRoot = added.json as Root;
      const oldBuild = machine(setup, { roots: [oldRoot], version: OLD }, open);
      const newBuild = machine(setup, { roots: [oldRoot, newRoot.publicKey], version: NEW }, open);
      expect(await oldBuild.activate(setup.licenseKey)).toEqual({ state: "valid" });
      advance(1);
      expect(await newBuild.activate(setup.licenseKey)).toEqual({ state: "valid" });
      expect((await activationRows(setup)).map((row) => row.version)).toEqual([OLD, NEW]);
      expect(await adoptionOf(setup, newRoot.id)).toMatchObject({ total: 2, adopted: 1, withoutVersion: 0 });

      const promoted = await harness.request(setup.owner, "POST", `${rootsPath(setup)}/${newRoot.id}/promote`, {
        force: true,
      });
      expect([promoted.status, promoted.text]).toEqual([200, promoted.text]);
      advance(60);
      expect(await oldBuild.refresh()).toEqual({ state: "valid" });
      expect(await newBuild.refresh()).toEqual({ state: "valid" });
      const [oldRow, newRow] = await activationRows(setup);
      expect(issuerRootOf(oldRow?.bundle ?? null)).toBe(await rootKidOf(oldRoot));
      expect(issuerRootOf(newRow?.bundle ?? null)).toBe(await rootKidOf(newRoot.publicKey));

      const retired = await harness.request(setup.owner, "POST", `${rootsPath(setup)}/${setup.trust.root?.id}/retire`, {
        force: true,
      });
      expect([retired.status, retired.text]).toEqual([200, retired.text]);
      advance(60);
      const freshBuild = machine(setup, { roots: [newRoot.publicKey], version: NEW }, open);
      expect(await freshBuild.activate(setup.licenseKey)).toEqual({ state: "valid" });
      expect(await newBuild.refresh()).toEqual({ state: "valid" });
      const fresh = (await activationRows(setup)).at(-1);
      expect(fresh?.version).toBe(NEW);
      expect(issuerRootOf(fresh?.bundle ?? null)).toBe(await rootKidOf(newRoot.publicKey));
    },
    TEST_TIMEOUT_MS,
  );
});
