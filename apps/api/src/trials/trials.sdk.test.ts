import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { seededRandom } from "@marquekey/db/testing/fixtures";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { Marquekey, MarquekeyError } from "@marquekey/sdk";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { serveHttp } from "../infra/runtime/server.ts";
import { useHarness } from "../infra/testing.ts";
import { currentRoot, modeOf as productMode } from "../trust/trust.service.ts";
import {
  lastLicenseKey,
  newBuyer,
  openTrialShop,
  RETURN_URL,
  startTrial,
  type TrialShop,
} from "./testing/trials.fixtures.ts";

const harness = useHarness("trials_sdk");
const random = seededRandom("trials_sdk");
const SDK_GO_DIR = resolve(import.meta.dir, "../../../../packages/sdk-go");
const HAS_GO = spawnSync("go", ["version"]).status === 0;

interface Outcome {
  link?: string | null;
  state?: string;
  code?: string;
  status?: number;
}

interface Client {
  trialUrl(): Promise<Outcome>;
  claimTrial(): Promise<Outcome>;
  redeem(code: string): Promise<Outcome>;
  activate(key: string): Promise<Outcome>;
}

interface Target {
  server: string;
  product: string;
  publicKey: string;
  dir: string;
}

let goDriver = "";
let scratch = "";
let host = "";
let serverUrl = "";
let server: ReturnType<typeof serveHttp> | undefined;

function failed(error: unknown): Outcome {
  if (error instanceof MarquekeyError) {
    return { code: error.code, ...(error.status === undefined ? {} : { status: error.status }) };
  }
  throw error;
}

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
  const opened = async (open: () => Promise<{ state: string; close(): void }>) => {
    try {
      const license = await open();
      license.close();
      return { state: license.state };
    } catch (error) {
      return failed(error);
    }
  };
  return {
    trialUrl: () => Marquekey.trialUrl(options, { returnUrl: RETURN_URL }).then((link) => ({ link }), failed),
    claimTrial: () => opened(() => Marquekey.claimTrial(options)),
    redeem: (code) => opened(() => Marquekey.redeemActivationCode(options, code)),
    activate: (key) =>
      opened(async () => {
        const license = await Marquekey.load(options);
        return license.activate(key);
      }),
  };
}

async function goRun(target: Target, command: Record<string, string>): Promise<Outcome> {
  const input = { ...target, ...command, now: numericDate(harness.clock.now()) };
  const child = spawn(goDriver, [JSON.stringify(input)], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (chunk: Buffer) => {
    text += chunk.toString();
  });
  await new Promise((done) => child.on("close", done));
  return JSON.parse(text) as Outcome;
}

function goClient(target: Target): Client {
  return {
    trialUrl: () => goRun(target, { op: "trialUrl", returnUrl: RETURN_URL }),
    claimTrial: () => goRun(target, { op: "claimTrial" }),
    redeem: (code) => goRun(target, { op: "redeem", code }),
    activate: (key) => goRun(target, { op: "activate", key }),
  };
}

const SDKS = [
  { name: "TypeScript", open: tsClient, runs: true },
  { name: "Go", open: goClient, runs: HAS_GO },
];

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "marquekey-trials-sdk-"));
  if (HAS_GO) {
    goDriver = join(scratch, "sales");
    const built = spawnSync("go", ["build", "-o", goDriver, "./testdata/sales"], { cwd: SDK_GO_DIR, encoding: "utf8" });
    expect(built.stderr).toBe("");
  }
  server = serveHttp(
    (request) => {
      const { pathname, search } = new URL(request.url);
      return harness.app.request(new Request(`http://${host}${pathname}${search}`, request));
    },
    { port: 0, hostname: "127.0.0.1", trustedProxyHops: 0 },
  );
  serverUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await server?.stop();
  await rm(scratch, { recursive: true, force: true });
});

let directories = 0;

async function instanceOn(shop: TrialShop) {
  const scope = { vendorId: shop.vendorId, productId: shop.productId, mode: "test" as const };
  const root = await currentRoot(harness.db, scope, await productMode(harness.db, scope, "none"));
  if (!root) {
    throw new Error("the product has no root in test mode");
  }
  directories += 1;
  return {
    server: serverUrl,
    product: shop.productId,
    publicKey: root.publicKey,
    dir: join(scratch, `instance-${directories}`),
  };
}

function requestOf(link: string | null | undefined): string {
  return new URL(link ?? "").hash.replace(/^#request=/, "");
}

describe.each(SDKS)("the SDK in $name against the server", ({ open, runs }) => {
  let shop: TrialShop;

  beforeEach(async () => {
    shop = await openTrialShop(harness, random);
    host = shop.host;
  });

  afterEach(() => {
    host = "";
  });

  test.if(runs)("a trial goes from the request to the test store to the claim", async () => {
    const target = await instanceOn(shop);
    const client = open(target);
    const { link } = await client.trialUrl();
    expect(link).toStartWith(`http://${shop.host}`);
    expect(link).toContain(`/${shop.slug}/trial#request=`);
    expect(await client.claimTrial()).toMatchObject({ code: "trial_pending", status: 404 });

    const buyer = await newBuyer(harness, shop, random);
    const started = await startTrial(harness, shop, buyer, { request: requestOf(link) });
    expect(started.status).toBe(201);
    expect(await client.claimTrial()).toEqual({ state: "valid" });

    const key = await lastLicenseKey(harness, shop.vendorId);
    const stranger = open(await instanceOn(shop));
    expect(await stranger.activate(key)).toMatchObject({ code: "trial_instance_mismatch", status: 422 });
  });

  test.if(runs)("no trial is offered when the store has it off", async () => {
    const closed = await openTrialShop(harness, random, false);
    host = closed.host;
    expect((await open(await instanceOn(closed)).trialUrl()).link ?? null).toBeNull();
  });

  test.if(runs)("an activation code activates once and is refused unknown, used or expired", async () => {
    const setup = await activationFixtures(harness).licensed({ plan: { maxActivations: 5 } });
    host = new URL(harness.deps.config.MARQUEKEY_PUBLIC_URL).host;
    const fresh = () => {
      directories += 1;
      return open({
        server: serverUrl,
        product: setup.scope.productId,
        publicKey: setup.publicKey,
        dir: join(scratch, `instance-${directories}`),
      });
    };
    const createLink = async () => {
      const created = await harness.request(setup.owner, "POST", `/v1/licenses/${setup.license.id}/activation-links`);
      expect(created.status).toBe(201);
      return (created.json as { code: string }).code;
    };
    const refused = { code: "activation_code_invalid", status: 422 };
    const code = await createLink();
    expect(await fresh().redeem("ZZZZ-ZZZZ")).toMatchObject(refused);
    expect(await fresh().redeem(` ${code.toLowerCase()} `)).toEqual({ state: "valid" });
    expect(await fresh().redeem(code)).toMatchObject(refused);
    const expiring = await createLink();
    harness.clock.advance(16 * SECONDS.minute * 1000);
    expect(await fresh().redeem(expiring)).toMatchObject(refused);
  });
});
