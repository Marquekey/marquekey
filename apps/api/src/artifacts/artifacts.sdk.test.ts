import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { artifactFiles, artifacts } from "@marquekey/db/artifacts";
import { formatBundle, parseBundle } from "@marquekey/format/sign";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { Marquekey, MarquekeyError } from "@marquekey/sdk";
import { eq } from "drizzle-orm";
import { activationFixtures } from "../activations/testing/activations.fixtures.ts";
import { ROUTE_MODULES } from "../infra/routes.registry.ts";
import { serveHttp } from "../infra/runtime/server.ts";
import { useHarness } from "../infra/testing.ts";
import { resignDueManifests } from "./artifacts.manifest.ts";
import { localPath } from "./artifacts.storage.ts";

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

const harness = useHarness("artifacts_sdk", ROUTE_MODULES, { publicUrl: SERVER_URL });
const fixtures = activationFixtures(harness);

interface Update {
  release: string;
  version: string;
  files: string[];
}

interface Outcome {
  state?: string;
  code?: string;
  update?: Update | null;
}

interface Target {
  server: string;
  product: string;
  publicKey: string;
  dir: string;
}

interface Client {
  activate(key: string): Promise<Outcome>;
  update(slug: string, to: string): Promise<Outcome>;
}

let goDriver = "";
let scratch = "";
let directories = 0;
let versions = 0;
let server: ReturnType<typeof serveHttp> | undefined;

function failed(error: unknown): Outcome {
  if (error instanceof MarquekeyError) {
    return { code: error.code };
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
    timeoutMs: 5_000,
    clock: () => harness.clock.now().getTime(),
  };
  return {
    activate: async (key) => {
      const license = await Marquekey.load(options);
      return license.activate(key).then(
        () => ({ state: license.state }),
        (error: unknown) => failed(error),
      );
    },
    update: async (slug, to) => {
      const license = await Marquekey.load(options);
      try {
        const found = await license.checkUpdate({ slug });
        if (found === null) {
          return {};
        }
        for (const file of found.files) {
          await license.download(file.path, { to });
        }
        return {
          update: { release: found.sub, version: found.version, files: found.files.map((file) => file.path) },
        };
      } catch (error) {
        return failed(error);
      } finally {
        license.close();
      }
    },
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
    activate: (key) => goRun(target, { op: "activate", key }),
    update: (slug, to) => goRun(target, { op: "update", slug, to }),
  };
}

const SDKS = [
  { name: "TypeScript", open: tsClient, runs: true },
  { name: "Go", open: goClient, runs: HAS_GO },
];

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "marquekey-artifacts-sdk-"));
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

type Setup = Awaited<ReturnType<typeof fixtures.licensed>>;

function nextMinute() {
  harness.clock.advance(SECONDS.minute * 1000);
}

async function publish(setup: Setup, slug: string, content: string) {
  const version = `1.${versions++}.0`;
  const created = await harness.request(setup.owner, "POST", "/v1/artifacts", {
    productId: setup.scope.productId,
    name: slug,
    slug,
    version,
  });
  expect(created.status).toBe(201);
  const { id } = created.json as { id: string };
  const data = new TextEncoder().encode(content);
  const added = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/files`, {
    platform: "linux-amd64",
    filename: `${slug}.tar.gz`,
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  });
  expect(added.status).toBe(201);
  const file = added.json as { id: string; upload: { url: string } };
  const stored = await fetch(file.upload.url, {
    method: "PUT",
    headers: { ...(await harness.credentialHeaders(setup.owner)), "content-type": "application/octet-stream" },
    body: data,
  });
  expect(stored.status).toBe(200);
  const published = await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/publish`);
  expect(published.status).toBe(200);
  nextMinute();
  return { id, fileId: file.id, version };
}

const yank = async (setup: Setup, id: string) =>
  expect((await harness.request(setup.owner, "POST", `/v1/artifacts/${id}/yank`, {})).status).toBe(200);

async function instanceOf(open: (target: Target) => Client) {
  const setup = await fixtures.licensed({ plan: { maxActivations: 5 } });
  directories += 1;
  const dir = join(scratch, `instance-${directories}`);
  const client = open({ server: SERVER_URL, product: setup.scope.productId, publicKey: setup.publicKey, dir });
  expect(await client.activate(setup.licenseKey)).toMatchObject({ state: "valid" });
  return { setup, client, to: join(dir, "downloads") };
}

describe.each(SDKS)("the SDK in $name against the real routes", ({ open, runs }) => {
  test.if(runs)("two artifacts of a channel update without blocking each other", async () => {
    const { setup, client, to } = await instanceOf(open);
    const cli = await publish(setup, "cli", "the cli");
    const backend = await publish(setup, "server", "the server");
    const installedServer = await client.update("server", to);
    expect(installedServer.update).toMatchObject({ release: backend.id, files: ["server.tar.gz"] });
    expect(await readFile(join(to, "server.tar.gz"), "utf8")).toBe("the server");
    expect((await client.update("cli", to)).update).toMatchObject({ release: cli.id });
    expect((await client.update("cli", to)).update ?? null).toBeNull();
    const newer = await publish(setup, "cli", "the next cli");
    expect((await client.update("cli", to)).update).toMatchObject({ release: newer.id });
    expect(await readFile(join(to, "cli.tar.gz"), "utf8")).toBe("the next cli");
    const nextServer = await publish(setup, "server", "the next server");
    expect((await client.update("server", to)).update).toMatchObject({ release: nextServer.id });
  });

  test.if(runs)("withdrawing releases leaves checkUpdate with no update, never with an error", async () => {
    const { setup, client, to } = await instanceOf(open);
    const old = await publish(setup, "cli", "old");
    const fresh = await publish(setup, "cli", "fresh");
    expect((await client.update("cli", to)).update).toMatchObject({ release: fresh.id });
    await yank(setup, fresh.id);
    const afterYank = await client.update("cli", to);
    expect(afterYank.code).toBeUndefined();
    expect(afterYank.update ?? null).toBeNull();
    await yank(setup, old.id);
    const empty = await client.update("cli", to);
    expect(empty.code).toBeUndefined();
    expect(empty.update ?? null).toBeNull();
  });

  test.if(runs)("signing an old release again keeps its pub and the newer one is still accepted", async () => {
    const { setup, client, to } = await instanceOf(open);
    const old = await publish(setup, "cli", "old");
    expect((await client.update("cli", to)).update).toMatchObject({ release: old.id });
    harness.clock.advance(16 * SECONDS.day * 1000);
    await resignDueManifests(harness.deps);
    const again = await client.update("cli", to);
    expect(again.code).toBeUndefined();
    expect(again.update ?? null).toBeNull();
    const fresh = await publish(setup, "cli", "fresh");
    expect((await client.update("cli", to)).update).toMatchObject({ release: fresh.id });
  });

  test.if(runs)("a manifest with a changed sha256 does not verify", async () => {
    const { setup, client, to } = await instanceOf(open);
    const release = await publish(setup, "cli", "the honest file");
    const [row] = await harness.db.select().from(artifacts).where(eq(artifacts.id, release.id));
    const parts = parseBundle(row?.manifests.vendor ?? "", "artifact-manifest+jwt");
    const [header, payload, signature] = parts.leaf.split(".") as [string, string, string];
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { files: { sha256: string }[] };
    claims.files[0] = { ...claims.files[0], sha256: "0".repeat(64) };
    const leaf = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`;
    const serve = (vendor: string) =>
      harness.db.update(artifacts).set({ manifests: { vendor } }).where(eq(artifacts.id, release.id));
    await serve(formatBundle({ ...parts, leaf }));
    expect(await client.update("cli", to)).toMatchObject({ code: "invalid_document" });
    await serve(formatBundle(parts));
    expect((await client.update("cli", to)).update).toMatchObject({ release: release.id });
  });

  test.if(runs)("a file that does not match the manifest is refused", async () => {
    const { setup, client, to } = await instanceOf(open);
    const release = await publish(setup, "cli", "the honest file");
    const [row] = await harness.db.select().from(artifactFiles).where(eq(artifactFiles.id, release.fileId));
    await writeFile(localPath(harness.deps, setup.scope.vendorId, row?.storageKey ?? ""), "the altered file");
    expect(await client.update("cli", to)).toMatchObject({ code: "artifact_integrity_failed" });
  });
});
