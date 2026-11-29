import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { plans } from "@marquekey/db/plans";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { Marquekey, MarquekeyError } from "@marquekey/sdk";
import { eq } from "drizzle-orm";
import { serveHttp } from "../infra/runtime/server.ts";
import { useHarness } from "../infra/testing.ts";
import { activationFixtures, type Licensed } from "./testing/activations.fixtures.ts";

async function freePort(): Promise<number> {
  const probe = serveHttp(() => new Response(), { port: 0, hostname: "127.0.0.1", trustedProxyHops: 0 });
  const port = Number(probe.port);
  await probe.stop();
  return port;
}

const PORT = await freePort();
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const SDK_GO_DIR = resolve(import.meta.dir, "../../../../packages/sdk-go");
const HAS_GO = spawnSync("go", ["version"]).status === 0;
const LEASE_SECONDS = 3_600;
const BACKGROUND_WAIT_MS = 3_000;
const TEST_TIMEOUT_MS = 120_000;

const harness = useHarness("leases_sdk", undefined, { publicUrl: SERVER_URL });
const fixtures = activationFixtures(harness);

interface Outcome {
  state?: string;
  code?: string;
  serverReason?: string;
}

interface Target {
  server: string;
  product: string;
  publicKey: string;
  dir: string;
}

interface Client {
  activate(key: string): Promise<Outcome>;
  load(): Promise<Outcome>;
  refresh(): Promise<Outcome>;
  background(): Promise<Outcome>;
  borrow(seconds: number): Promise<Outcome>;
  release(): Promise<Outcome>;
}

let goDriver = "";
let scratch = "";
let directories = 0;
let server: ReturnType<typeof serveHttp> | undefined;

function serve() {
  server = serveHttp((request) => harness.app.request(request), {
    port: PORT,
    hostname: "127.0.0.1",
    trustedProxyHops: 0,
  });
}

async function goOffline() {
  await server?.stop();
  server = undefined;
}

function failed(error: unknown): Outcome {
  if (error instanceof MarquekeyError) {
    return { code: error.code };
  }
  throw error;
}

type Loaded = Awaited<ReturnType<typeof Marquekey.load>>;

const outcomeOf = (license: Loaded): Outcome => ({
  state: license.state,
  ...(license.serverReason === null ? {} : { serverReason: license.serverReason }),
});

function tsClient(target: Target): Client {
  const options = {
    product: target.product,
    publicKey: target.publicKey,
    server: target.server,
    storage: Marquekey.fileStorage(target.dir),
    autoRefresh: false,
    timeoutMs: 2_000,
    clock: () => harness.clock.now().getTime(),
  };
  const using = async (use: (license: Loaded) => Promise<unknown>): Promise<Outcome> => {
    const license = await Marquekey.load(options);
    try {
      await use(license);
      return outcomeOf(license);
    } catch (error) {
      return failed(error);
    } finally {
      license.close();
    }
  };
  return {
    activate: (key) => using((license) => license.activate(key)),
    load: () => using(async () => undefined),
    refresh: () => using((license) => license.refresh()),
    borrow: (seconds) => using((license) => license.borrow(seconds)),
    release: () => using((license) => license.release()),
    background: async () => {
      const license = await Marquekey.load({ ...options, autoRefresh: true });
      const changed = new Promise((done) => license.onChange(done));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise((done) => {
        timer = setTimeout(done, BACKGROUND_WAIT_MS);
      });
      await Promise.race([changed, waited]);
      clearTimeout(timer);
      license.close();
      return outcomeOf(license);
    },
  };
}

async function goRun(target: Target, command: Record<string, unknown>): Promise<Outcome> {
  const input = { ...target, ...command, now: numericDate(harness.clock.now()), waitMs: BACKGROUND_WAIT_MS };
  const child = spawn(goDriver, [JSON.stringify(input)], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (chunk: Buffer) => {
    text += chunk.toString();
  });
  await new Promise((done) => child.on("close", done));
  const { state, code, serverReason } = JSON.parse(text) as Outcome;
  return {
    ...(state === undefined ? {} : { state }),
    ...(code === undefined ? {} : { code }),
    ...(serverReason === undefined ? {} : { serverReason }),
  };
}

function goClient(target: Target): Client {
  return {
    activate: (key) => goRun(target, { op: "activate", key }),
    load: () => goRun(target, { op: "load" }),
    refresh: () => goRun(target, { op: "refresh" }),
    background: () => goRun(target, { op: "background" }),
    borrow: (seconds) => goRun(target, { op: "borrow", seconds }),
    release: () => goRun(target, { op: "release" }),
  };
}

const SDKS = [
  { name: "TypeScript", open: tsClient, runs: true },
  { name: "Go", open: goClient, runs: HAS_GO },
];

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "marquekey-leases-sdk-"));
  if (HAS_GO) {
    goDriver = join(scratch, "sales");
    const built = spawnSync("go", ["build", "-o", goDriver, "./testdata/sales"], { cwd: SDK_GO_DIR, encoding: "utf8" });
    expect(built.stderr).toBe("");
  }
  serve();
});

afterEach(() => {
  if (server === undefined) {
    serve();
  }
});

afterAll(async () => {
  await server?.stop();
  await rm(scratch, { recursive: true, force: true });
});

function advance(seconds: number) {
  harness.clock.advance(seconds * 1000);
}

function pool(max: number) {
  return fixtures.licensed({ plan: { licensingModel: "floating", maxActivations: max } });
}

function machine(setup: Licensed, open: (target: Target) => Client): Client {
  directories += 1;
  const dir = join(scratch, `instance-${directories}`);
  return open({ server: SERVER_URL, product: setup.scope.productId, publicKey: setup.publicKey, dir });
}

async function leasesOf(setup: Licensed) {
  return harness.db.select().from(floatingLeases).where(eq(floatingLeases.licenseId, setup.license.id));
}

async function liveLeasesOf(setup: Licensed) {
  const now = harness.clock.now();
  return (await leasesOf(setup)).filter((row) => row.releasedAt === null && row.expiresAt > now);
}

describe.each(SDKS)("the SDK in $name keeps a floating lease against the real routes (07 5.8)", ({ open, runs }) => {
  test.if(runs)(
    "a running instance renews its lease in the background past renewAfter",
    async () => {
      const setup = await pool(2);
      const client = machine(setup, open);
      expect(await client.activate(setup.licenseKey)).toEqual({ state: "valid" });
      const [taken] = await leasesOf(setup);
      expect(taken?.expiresAt.getTime()).toBe(harness.clock.now().getTime() + LEASE_SECONDS * 1000);
      advance(LEASE_SECONDS / 2 + 60);
      expect(await client.background()).toEqual({ state: "valid" });
      const [renewed] = await liveLeasesOf(setup);
      expect(renewed?.id).toBe(taken?.id);
      expect(renewed?.expiresAt.getTime()).toBe(harness.clock.now().getTime() + LEASE_SECONDS * 1000);
      advance(LEASE_SECONDS - 60);
      expect(await client.load()).toEqual({ state: "valid" });
    },
    TEST_TIMEOUT_MS,
  );

  test.if(runs)(
    "without network the lease runs out, the copy expires, and with network back it takes a seat again",
    async () => {
      const setup = await pool(1);
      const client = machine(setup, open);
      expect(await client.activate(setup.licenseKey)).toEqual({ state: "valid" });
      await goOffline();
      advance(LEASE_SECONDS / 2 + 60);
      expect(await client.background()).toEqual({ state: "valid" });
      advance(LEASE_SECONDS / 2);
      expect(await client.load()).toEqual({ state: "expired" });
      expect(await liveLeasesOf(setup)).toHaveLength(0);
      serve();
      advance(60);
      expect(await client.background()).toEqual({ state: "valid" });
      expect(await liveLeasesOf(setup)).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  test.if(runs)(
    "a borrow keeps working without network until it ends, past the life of a lease",
    async () => {
      const setup = await pool(1);
      const client = machine(setup, open);
      expect(await client.activate(setup.licenseKey)).toEqual({ state: "valid" });
      advance(60);
      expect(await client.borrow(SECONDS.day * 3)).toEqual({ state: "valid" });
      const [borrowed] = await liveLeasesOf(setup);
      expect(borrowed?.kind).toBe("borrow");
      expect(borrowed?.expiresAt.getTime()).toBe(harness.clock.now().getTime() + SECONDS.day * 3 * 1000);
      await goOffline();
      advance(SECONDS.day * 2);
      expect(await client.background()).toEqual({ state: "valid" });
      advance(SECONDS.day + 60);
      expect(await client.load()).toEqual({ state: "expired" });
      serve();
      expect(await client.borrow(SECONDS.day * 365)).toEqual({ code: "borrow_too_long" });
    },
    TEST_TIMEOUT_MS,
  );

  test.if(runs)(
    "release on close frees the seat for another instance, and the next start takes one again",
    async () => {
      const setup = await pool(1);
      const first = machine(setup, open);
      const second = machine(setup, open);
      expect(await first.activate(setup.licenseKey)).toEqual({ state: "valid" });
      advance(60);
      expect(await second.activate(setup.licenseKey)).toEqual({ code: "pool_exhausted" });
      expect(await first.release()).toEqual({ state: "unlicensed" });
      const [released] = await leasesOf(setup);
      expect(released?.releasedAt).not.toBeNull();
      expect(await first.load()).toEqual({ state: "unlicensed" });
      advance(60);
      expect(await second.activate(setup.licenseKey)).toEqual({ state: "valid" });
      advance(60);
      expect(await first.background()).toEqual({ state: "unlicensed", serverReason: "pool_exhausted" });
      expect(await second.release()).toEqual({ state: "unlicensed" });
      advance(60);
      expect(await first.refresh()).toEqual({ state: "valid" });
      expect(await liveLeasesOf(setup)).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  test.if(runs)(
    "a pool that shrank refuses the renewal and the lease runs until it ends",
    async () => {
      const setup = await pool(2);
      const first = machine(setup, open);
      const second = machine(setup, open);
      expect(await first.activate(setup.licenseKey)).toEqual({ state: "valid" });
      expect(await second.activate(setup.licenseKey)).toEqual({ state: "valid" });
      await harness.db.update(plans).set({ maxActivations: 1 }).where(eq(plans.id, setup.plan.id));
      advance(LEASE_SECONDS / 2 + 60);
      expect(await first.background()).toEqual({ state: "valid", serverReason: "pool_exhausted" });
      advance(LEASE_SECONDS / 2);
      expect(await first.load()).toEqual({ state: "expired", serverReason: "pool_exhausted" });
    },
    TEST_TIMEOUT_MS,
  );

  test.if(runs)(
    "on a plan that is not floating the lease calls answer lease_not_found and change nothing",
    async () => {
      const setup = await fixtures.licensed({ plan: { maxActivations: 2 } });
      const client = machine(setup, open);
      expect(await client.activate(setup.licenseKey)).toEqual({ state: "valid" });
      expect(await client.borrow(SECONDS.hour)).toEqual({ code: "lease_not_found" });
      expect(await client.release()).toEqual({ code: "lease_not_found" });
      expect(await client.load()).toEqual({ state: "valid" });
    },
    TEST_TIMEOUT_MS,
  );
});
