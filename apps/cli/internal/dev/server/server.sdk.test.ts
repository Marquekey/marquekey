import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { generateSigningKey } from "../../../../../packages/format/src/composite.ts";
import { encodePublicKey } from "../../../../../packages/format/src/sign.ts";
import { devBundle } from "../../../../../packages/sdk-ts/src/dev/index.ts";

const CLI_MODULE = fileURLToPath(new URL("../../..", import.meta.url));
const APP = fileURLToPath(new URL("sdk-app.ts", import.meta.url));
const DEV_ROOT_CONDITION = "--conditions=marquekey-dev-root";
const NODE = spawnSync("node", ["--version"]).status === 0 ? "node" : null;
const RUNTIMES: [string, string[]][] = [
  ["bun", ["bun", DEV_ROOT_CONDITION, APP]],
  ...(NODE === null
    ? []
    : [["node", [NODE, "--experimental-strip-types", "--no-warnings", DEV_ROOT_CONDITION, APP]] as [string, string[]]]),
];
const PRODUCT = "prod_local";

interface Ready {
  url: string;
  licenseKey: string;
  devPublicKey: string;
  activations: string;
}

interface Running extends Ready {
  stop(): Promise<void>;
}

interface Snapshot {
  state: string | null;
  serverStatus: string | null;
  sso: boolean;
  seats: number;
  warnings: string[];
  error: { code: string; status: number | null } | null;
  instance: string | null;
  page: { status: number; disposition: string | null; body: string } | null;
}

interface App {
  load(name: string, server: Ready, publicKey?: string): Promise<Snapshot>;
  activate(name: string, key: string): Promise<Snapshot>;
  refresh(name: string): Promise<Snapshot>;
  deactivate(name: string): Promise<Snapshot>;
  screen(name: string, fields?: Record<string, string>): Promise<Snapshot>;
}

let directory = "";
let binary = "";
let testRoot = "";
let config = "";
let port = 0;
const running: Running[] = [];
const apps: ChildProcess[] = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0));
    });
  });
}

function stopped(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => resolve());
    child.kill("SIGINT");
  });
}

function start(...args: string[]): Promise<Running> {
  const child = spawn(binary, ["dev", "--json", "--product", PRODUCT, "--port", String(port), ...args], {
    env: { ...process.env, XDG_CONFIG_HOME: config, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let errors = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    errors += chunk.toString();
  });
  return new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`dev exited with ${code}: ${errors}`)));
    createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
      const event = JSON.parse(line) as Ready & { type: string };
      if (event.type === "ready") {
        const server = { ...event, stop: () => stopped(child) };
        running.push(server);
        resolve(server);
      }
    });
  });
}

async function randomPublicKey(): Promise<Uint8Array> {
  return new Uint8Array(Buffer.from((await generateSigningKey()).publicKey, "base64url"));
}

function startApp(runtime: string[] = RUNTIMES[0]?.[1] ?? []): App {
  const [command = "bun", ...args] = runtime;
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
  apps.push(child);
  const waiting: ((answer: Snapshot) => void)[] = [];
  createInterface({ input: child.stdout as NodeJS.ReadableStream }).on("line", (line) => {
    waiting.shift()?.(JSON.parse(line) as Snapshot);
  });
  const send = (command: Record<string, unknown>) =>
    new Promise<Snapshot>((resolve) => {
      waiting.push(resolve);
      child.stdin?.write(`${JSON.stringify(command)}\n`);
    });
  return {
    load: (name, server, publicKey = testRoot) =>
      send({
        op: "load",
        name,
        options: { product: PRODUCT, publicKey, devPublicKey: server.devPublicKey, server: server.url },
      }),
    activate: (name, key) => send({ op: "activate", name, key }),
    refresh: (name) => send({ op: "refresh", name }),
    deactivate: (name) => send({ op: "deactivate", name }),
    screen: (name, fields) =>
      send({ op: "ui", name, ...(fields === undefined ? { method: "GET" } : { method: "POST", fields }) }),
  };
}

interface SavedActivation {
  jkt: string;
  deactivatedAt?: number;
}

function savedActivations(server: Ready): SavedActivation[] {
  return (JSON.parse(readFileSync(server.activations, "utf8")) as { activations: SavedActivation[] }).activations;
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "marquekey-dev-server-"));
  binary = join(directory, "marquekey");
  const built = spawnSync("go", ["build", "-o", binary, "./cmd/marquekey"], { cwd: CLI_MODULE, encoding: "utf8" });
  if (built.status !== 0) {
    throw new Error(`go build failed: ${built.stderr}`);
  }
  testRoot = encodePublicKey("test", await randomPublicKey());
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.stop()));
  await Promise.all(apps.splice(0).map((app) => stopped(app)));
  config = "";
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

async function fresh(): Promise<void> {
  config = mkdtempSync(join(directory, "machine-"));
  port = await freePort();
}

describe("the license screen against marquekey dev (02 5.16)", () => {
  test.each(RUNTIMES)("activates, deactivates and goes offline from the page (%s)", async (_, runtime) => {
    await fresh();
    const server = await start("--features", "sso,audit", "--limit", "seats=10");
    const app = startApp(runtime);
    await app.load("a", server);
    const first = (await app.screen("a")).page;
    expect(first?.status).toBe(200);
    expect(first?.body).toContain("Sin activar");
    expect(first?.body).not.toMatch(/marquekey/i);

    const wrong = (await app.screen("a", { intent: "activate", key: "mk_lic_dev_wrong" })).page;
    expect(wrong?.body).toContain('role="alert"');
    expect(wrong?.body).not.toContain("invalid_license_key");

    const active = await app.screen("a", { intent: "activate", key: server.licenseKey });
    expect(active.state).toBe("valid");
    expect(active.page?.body).toContain("Licencia activada.");
    expect(active.page?.body).toContain("<li>sso</li>");
    expect(active.page?.body).not.toMatch(/marquekey/i);

    const off = await app.screen("a", { intent: "deactivate" });
    expect(off.state).toBe("unlicensed");
    expect(off.page?.body).toContain("Esta copia ya no está activada.");
    expect(savedActivations(server)).toEqual([expect.objectContaining({ deactivatedAt: expect.any(Number) })]);

    const request = (await app.screen("a", { intent: "request", kind: "activation", key: server.licenseKey })).page;
    expect(request?.disposition).toContain("license-request.txt");
    expect(request?.body.split(".")).toHaveLength(3);
    const instance = (await app.screen("a")).instance as string;
    const response = await devBundle({
      product: PRODUCT,
      instance,
      rootFile: join(config, "marquekey", "dev-root.json"),
      features: ["sso", "audit"],
      limits: { seats: 10 },
      server: server.url,
    });
    const installed = await app.screen("a", { intent: "install", bundle: response });
    expect(installed.state).toBe("valid");
    expect(installed.page?.body).toContain("Licencia instalada.");
  });
});

describe("the TypeScript SDK against marquekey dev", () => {
  test.each(RUNTIMES)(
    "activates, refreshes and deactivates with the deterministic mk_lic_dev_ key (%s)",
    async (_, runtime) => {
      await fresh();
      const server = await start("--features", "sso,audit", "--limit", "seats=10");
      expect(server.url).toBe(`http://127.0.0.1:${port}`);
      expect(server.licenseKey).toStartWith("mk_lic_dev_");
      const app = startApp(runtime);
      await app.load("a", server);
      expect((await app.activate("a", "mk_lic_dev_wrong")).error).toEqual({ code: "invalid_license_key", status: 401 });
      expect(await app.activate("a", server.licenseKey)).toMatchObject({
        state: "valid",
        sso: true,
        seats: 10,
        error: null,
      });
      expect(await app.refresh("a")).toMatchObject({ state: "valid", serverStatus: "active", error: null });
      expect(await app.deactivate("a")).toMatchObject({ state: "unlicensed", error: null });
      expect(savedActivations(server)).toEqual([expect.objectContaining({ deactivatedAt: expect.any(Number) })]);
      expect(await app.activate("a", server.licenseKey)).toMatchObject({ state: "valid", error: null });
    },
  );

  test.each(RUNTIMES)("an empty publicKey activates with the development root (%s)", async (_, runtime) => {
    await fresh();
    const server = await start("--features", "sso");
    const app = startApp(runtime);
    expect(await app.load("a", server, "")).toMatchObject({ state: "unlicensed", error: null });
    expect(await app.activate("a", server.licenseKey)).toMatchObject({ state: "valid", sso: true, error: null });
    expect(await app.refresh("a")).toMatchObject({ state: "valid", serverStatus: "active", error: null });
  });

  test("a restart keeps the key and the activations; --reset makes the app activate again with the same key", async () => {
    await fresh();
    const first = await start("--features", "sso");
    const app = startApp();
    await app.load("a", first);
    expect(await app.activate("a", first.licenseKey)).toMatchObject({ state: "valid", error: null });
    await first.stop();

    const second = await start("--features", "sso");
    expect(second.licenseKey).toBe(first.licenseKey);
    expect(await app.refresh("a")).toMatchObject({ state: "valid", serverStatus: "active", error: null });
    await second.stop();

    const reset = await start("--features", "sso", "--reset");
    expect(reset.licenseKey).toBe(first.licenseKey);
    expect(await app.refresh("a")).toMatchObject({ state: "valid", sso: true, error: null });
    expect(savedActivations(reset)).toHaveLength(1);
  });

  test("--instance-limit-reached rejects new activations and keeps the active ones", async () => {
    await fresh();
    const open = await start();
    const app = startApp();
    await app.load("active", open);
    await app.activate("active", open.licenseKey);
    await open.stop();

    const full = await start("--instance-limit-reached");
    await app.load("newcomer", full);
    expect(await app.activate("newcomer", full.licenseKey)).toMatchObject({
      state: "unlicensed",
      error: { code: "instance_limit_reached", status: 409 },
    });
    expect(await app.refresh("active")).toMatchObject({ state: "valid", error: null });
  });

  test("--server-down answers 503 and the app keeps its document in grace", async () => {
    await fresh();
    const up = await start("--state", "grace", "--features", "sso");
    const app = startApp();
    await app.load("a", up);
    expect(await app.activate("a", up.licenseKey)).toMatchObject({ state: "grace", error: null });
    await up.stop();

    await start("--state", "grace", "--features", "sso", "--server-down");
    expect(await app.refresh("a")).toMatchObject({
      state: "grace",
      sso: true,
      error: { code: "service_unavailable", status: 503 },
    });
  });

  test("--clock-skew makes the SDK sign again with serverTime and warn clock_skew", async () => {
    await fresh();
    const server = await start("--clock-skew", "-400");
    const app = startApp();
    await app.load("a", server);
    expect(await app.activate("a", server.licenseKey)).toMatchObject({ state: "valid", error: null });
    const refreshed = await app.refresh("a");
    expect(refreshed).toMatchObject({ serverStatus: "active", error: null });
    expect(refreshed.warnings).toContain("clock_skew");
  });

  test("--state revoked activates and the refresh answers revoked", async () => {
    await fresh();
    const server = await start("--state", "revoked");
    const app = startApp();
    await app.load("a", server);
    expect(await app.activate("a", server.licenseKey)).toMatchObject({ state: "valid", error: null });
    expect(await app.refresh("a")).toMatchObject({ state: "unlicensed", serverStatus: "revoked", error: null });
  });
});
