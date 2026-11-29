import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { verifyBrand } from "../../../sdk-ts/src/brand.ts";
import { MarquekeyError } from "../../../sdk-ts/src/errors.ts";
import { claimTrial, loadLicense, redeemActivationCode, trialUrl } from "../../../sdk-ts/src/license.ts";
import { memoryStorage } from "../../../sdk-ts/src/storage.ts";
import {
  ISSUER_SUBS,
  LICENSE_KEY,
  LICENSE_SUBS,
  OTHER_LICENSE_KEY,
  PRODUCT,
  START,
  startFakeServer,
} from "../../../sdk-ts/src/testing/fixtures.ts";
import { copyOf } from "../../../sdk-ts/src/testing/harness.ts";
import type { Route } from "../../../sdk-ts/src/testing/server.ts";
import type {
  License,
  LicenseStorage,
  OfflineRequestKind,
  OfflineRequestOptions,
  ServerStatus,
} from "../../../sdk-ts/src/types.ts";

interface Command {
  op: string;
  client?: string;
  from?: string;
  key?: string;
  seconds?: number;
  route?: Route;
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  serverStatus?: ServerStatus;
  reason?: string;
  changed?: boolean;
  kind?: OfflineRequestKind;
  takeover?: boolean;
  qr?: boolean;
  text?: string;
  url?: string;
  seq?: number;
  epoch?: number;
  counters?: Record<string, number>;
  publicKey?: string;
  returnUrl?: string;
  approve?: boolean;
  code?: string;
  slug?: string;
  channel?: string;
  version?: string;
  age?: number;
  life?: number;
  file?: string;
  files?: Record<string, string>;
  pool?: number;
  relay?: boolean;
  vector?: string;
}

let now = START * 1000;
const closers: Array<() => Promise<void>> = [];
const server = await startFakeServer(() => now);
const relay = await startRelay();
const clients = new Map<string, { license: License; storage: LicenseStorage; dir: string }>();
const warnings = new Set<string>();
const scratch = await mkdtemp(join(tmpdir(), "marquekey-differential-"));
let lastRelease: Awaited<ReturnType<typeof server.publishRelease>> | undefined;

const BRAND_VECTORS = join(import.meta.dir, "../../../format/vectors/brand");

interface FakeRelay {
  url: string;
  reason: string | undefined;
  last: Map<string, string>;
  kept: Map<string, string>;
  bundles: Map<string, string>;
  answered: Set<string>;
  queued: Set<string>;
}

function fingerprintOf(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

function kidOf(token: string): string {
  const header = JSON.parse(Buffer.from(token.split(".")[0] ?? "", "base64url").toString("utf8")) as { kid: string };
  return header.kid;
}

function timestamps() {
  return {
    renewAfter: new Date(now + 86_400_000).toISOString(),
    serverTime: new Date(now).toISOString(),
  };
}

async function relayAnswer(relay: FakeRelay, path: string, token: string): Promise<{ status: number; body: unknown }> {
  const kid = kidOf(token);
  if (path.endsWith("/activate")) {
    if (!relay.queued.has(kid)) {
      relay.queued.add(kid);
      const code = "activation_queued";
      const docUrl = `https://docs.marquekey.com/errors/${code}`;
      return { status: 409, body: { code, message: "queued", nextStep: "export", docUrl, relay: true } };
    }
    const bundle = await server.answerOffline(token);
    relay.bundles.set(kid, bundle);
    return {
      status: 200,
      body: { activationId: "act_01JB7R1N8C4D5E6F7G8H9J0K1M", bundle, ...timestamps(), relay: true },
    };
  }
  if (path.endsWith("/deactivate")) {
    return { status: 200, body: { deactivatedAt: new Date(now).toISOString(), relay: true } };
  }
  relay.last.set(kid, token);
  const kept = relay.kept.get(kid) ?? token;
  const changed = relay.answered.has(kid);
  if (path.endsWith("/refresh")) {
    relay.answered.delete(kid);
  }
  const check = {
    serverStatus: "active",
    changed,
    ...timestamps(),
    relay: true,
    req: fingerprintOf(kept),
    ...(relay.reason === undefined ? {} : { reason: relay.reason }),
  };
  const bundle = relay.bundles.get(kid);
  const withBundle = path.endsWith("/refresh") && bundle !== undefined ? { bundle } : {};
  return { status: 200, body: { ...check, ...withBundle } };
}

async function startRelay(): Promise<FakeRelay> {
  const relay: FakeRelay = {
    url: "",
    reason: undefined,
    last: new Map(),
    kept: new Map(),
    bundles: new Map(),
    answered: new Set(),
    queued: new Set(),
  };
  const http = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", async () => {
      if (request.method === "GET") {
        response.writeHead(204).end();
        return;
      }
      const { request: token } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { request: string };
      const answer = await relayAnswer(relay, (request.url ?? "").split("?")[0] ?? "", token);
      response.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  relay.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  closers.push(() => new Promise((resolve) => http.close(() => resolve())));
  return relay;
}

async function relayOp(command: Command): Promise<Record<string, unknown> | null> {
  switch (command.op) {
    case "relayReason":
      relay.reason = command.reason;
      return {};
    case "relayExport":
      for (const [kid, token] of relay.last) {
        relay.kept.set(kid, token);
      }
      return {};
    case "relayImport":
      for (const [kid, token] of relay.kept) {
        relay.bundles.set(kid, await server.answerOffline(token));
        relay.answered.add(kid);
      }
      relay.kept.clear();
      return {};
    case "floating":
      server.pool = command.pool ?? null;
      return {};
    default:
      return null;
  }
}

interface BrandVector {
  input: { bundle: string; product: string; roots: string[]; now: number; assets: Record<string, string> };
}

async function brandOf(file: string): Promise<string> {
  const vector = JSON.parse(await readFile(join(BRAND_VECTORS, file), "utf8")) as BrandVector;
  const { bundle, product, roots, assets } = vector.input;
  const brand = await verifyBrand(bundle, {
    product,
    publicKey: roots,
    storage: memoryStorage(),
    clock: () => vector.input.now * 1000,
    onWarning: (warning: { code: string }) => warnings.add(warning.code),
    assets: Object.fromEntries(Object.entries(assets).map(([path, text]) => [path, Buffer.from(text, "base64url")])),
  });
  return `${brand.sub}/${brand.ver}/${brand.assets.length}`;
}

function client(name: string | undefined) {
  const found = clients.get(name ?? "");
  if (found === undefined) {
    throw new Error(`unknown client ${name}`);
  }
  return found;
}

const BUILD = { devRootAllowed: false };

function optionsOf(storage: LicenseStorage, publicKey: string = server.publicKey, url: string = server.url) {
  return {
    product: PRODUCT,
    publicKey,
    server: url,
    storage,
    autoRefresh: false,
    clock: () => now,
    onWarning: (warning: { code: string }) => warnings.add(warning.code),
  };
}

async function load(command: Command): Promise<License> {
  const storage = command.from === undefined ? memoryStorage() : await copyOf(client(command.from).storage);
  const url = command.relay === true ? relay.url : server.url;
  const license = await loadLicense(optionsOf(storage, command.publicKey, url), BUILD);
  const dir = await mkdtemp(join(scratch, "client-"));
  clients.set(command.client ?? "", { license, storage, dir });
  return license;
}

let answered = "";

function offlineOptionsOf(command: Command): OfflineRequestOptions {
  return {
    ...(command.key === undefined ? {} : { key: command.key }),
    ...(command.takeover === undefined ? {} : { takeover: command.takeover }),
    ...(command.qr === undefined ? {} : { qr: command.qr }),
  };
}

async function offlineRoundTrip(license: License, command: Command): Promise<void> {
  const kind = command.kind ?? "refresh";
  const answer = await server.answerOffline(await license.offlineRequest(kind, offlineOptionsOf(command)));
  if (kind === "deactivation") {
    answered = answer;
    return;
  }
  await license.installBundle(answer);
}

async function replacedBy(name: string | undefined, open: (storage: LicenseStorage) => Promise<License>) {
  const current = client(name);
  const next = await open(current.storage);
  current.license.close();
  current.license = next;
}

async function requestTrial(command: Command, storage: LicenseStorage): Promise<void> {
  const link = await trialUrl(optionsOf(storage), { returnUrl: command.returnUrl ?? "" }, BUILD);
  answered = link?.split("#")[0] ?? "";
  if (link !== null && command.approve === true) {
    await server.approveTrial(link);
  }
}

async function checkUpdate(license: License, command: Command): Promise<void> {
  const channel = command.channel === undefined ? {} : { channel: command.channel };
  const update = await license.checkUpdate({ slug: command.slug ?? "", ...channel }).finally(() => {
    answered = "none";
  });
  answered = update === null ? "none" : `${update.name}/${update.channel}/${update.version}`;
}

async function download(found: { license: License; dir: string }, file: string): Promise<void> {
  await found.license.download(file, { to: found.dir }).finally(async () => {
    answered = (await readdir(found.dir)).sort().join(",");
  });
}

async function recentReqsOf(storage: LicenseStorage): Promise<string> {
  const saved = JSON.parse((await storage.read())?.data ?? "{}") as { memory?: { recentReqs?: string[] } };
  return String(saved.memory?.recentReqs?.length ?? 0);
}

async function licenseOp(command: Command): Promise<License | undefined> {
  if (command.op === "load") {
    return load(command);
  }
  if (command.op === "verifyBrand") {
    answered = await brandOf(command.vector ?? "");
    return undefined;
  }
  const found = client(command.client);
  const { license, storage } = found;
  const run: Record<string, () => Promise<unknown>> = {
    activate: () => license.activate(command.key ?? ""),
    refresh: () => license.refresh(),
    deactivate: () => license.deactivate(),
    markRestored: () => license.markRestored(),
    confirmTakeover: () => license.confirmTakeover(),
    setServer: () => license.setServer(command.url ?? null),
    installBundle: () => license.installBundle(command.text ?? ""),
    offlineRequest: () => license.offlineRequest(command.kind ?? "refresh", offlineOptionsOf(command)),
    offlineRoundTrip: () => offlineRoundTrip(license, command),
    reportUsage: async () => license.reportUsage(command.counters ?? {}),
    trialUrl: () => requestTrial(command, storage),
    claimTrial: () => replacedBy(command.client, (on) => claimTrial(optionsOf(on), BUILD)),
    redeem: () => replacedBy(command.client, (on) => redeemActivationCode(optionsOf(on), command.code ?? "", BUILD)),
    checkUpdate: () => checkUpdate(license, command),
    download: () => download(found, command.file ?? ""),
    read: async () => undefined,
    borrow: () => license.borrow(command.seconds ?? 0),
    release: () => license.release(),
    recentReqs: async () => {
      answered = await recentReqsOf(storage);
    },
  };
  const operation = run[command.op];
  if (operation === undefined) {
    throw new Error(`unknown op ${command.op}`);
  }
  await operation();
  return client(command.client).license;
}

function snapshot(license: License | undefined) {
  const seats = license?.limit("seats") ?? 0;
  return {
    state: license?.state ?? "",
    reason: license?.reason ?? "",
    serverStatus: license?.serverStatus ?? "",
    serverReason: license?.serverReason ?? "",
    sso: license?.has("sso") ?? false,
    audit: license?.has("audit") ?? false,
    seats: seats === Number.POSITIVE_INFINITY ? "unlimited" : seats,
    upgrade:
      license === undefined ? [] : ["reports", "constructor", undefined].map((feature) => license.upgradeUrl(feature)),
  };
}

function failureOf(error: unknown) {
  if (error instanceof MarquekeyError) {
    const hasCause = error.code === "invalid_document" || error.code === "instance_mismatch";
    return { code: error.code, status: error.status ?? null, cause: hasCause ? String(error.cause ?? "") : "" };
  }
  throw error;
}

async function salesOp(command: Command): Promise<Record<string, unknown> | null> {
  switch (command.op) {
    case "offerTrial":
      server.trial = { available: true, days: 14 };
      return {};
    case "approveTrial":
      await server.approveTrial(command.url ?? "");
      return {};
    case "issueCode":
      if (command.code !== undefined && command.code !== "") {
        await server.issueActivationCode(command.code);
      }
      return {};
    case "publishRelease":
      lastRelease = await server.publishRelease({
        slug: command.slug ?? "",
        files: command.files ?? {},
        publishedAt: Math.floor(now / 1000) - (command.age ?? 0),
        ...(command.version === undefined ? {} : { version: command.version }),
        ...(command.life === undefined ? {} : { expiresAt: Math.floor(now / 1000) + command.life }),
      });
      return {};
    case "tamperRelease":
      for (const file of lastRelease?.files ?? []) {
        server.tamperFile(lastRelease as NonNullable<typeof lastRelease>, file.path, (content) => {
          const copy = Buffer.from(content);
          copy[0] = (copy[0] ?? 0) ^ 1;
          return copy;
        });
      }
      return {};
    default:
      return null;
  }
}

async function worldOp(command: Command): Promise<Record<string, unknown> | null> {
  switch (command.op) {
    case "advance":
      now += (command.seconds ?? 0) * 1000;
      return {};
    case "server":
      server.serverStatus = command.serverStatus ?? server.serverStatus;
      server.reason = command.reason;
      server.changed = command.changed ?? false;
      return {};
    case "canned":
      server.canned.set(command.route as Route, {
        status: command.status ?? 200,
        ...(command.body === undefined ? {} : { body: command.body }),
        ...(command.headers === undefined ? {} : { headers: command.headers }),
      });
      return {};
    case "uncanned":
      server.canned.delete(command.route as Route);
      return {};
    case "drop":
      server.dropped.add(command.route as Route);
      return {};
    case "undrop":
      server.dropped.delete(command.route as Route);
      return {};
    case "branding":
      server.branding = JSON.parse(command.body ?? "null");
      return {};
    case "links":
      server.links = JSON.parse(command.body ?? "null");
      return {};
    case "forget":
      server.forget();
      return {};
    case "acceptEpoch":
      server.acceptEpoch(LICENSE_SUBS[LICENSE_KEY], command.epoch ?? 0);
      return {};
    case "revoke":
      await server.revoke([ISSUER_SUBS[0] as string], command.seq ?? 1);
      return {};
    case "answerOffline":
      return { text: await server.answerOffline(command.text ?? "") };
    case "warnings":
      return { warnings: [...warnings].sort() };
    default:
      return (await relayOp(command)) ?? salesOp(command);
  }
}

process.stdout.write(
  `${JSON.stringify({ url: server.url, relayUrl: relay.url, publicKey: server.publicKey, product: PRODUCT, key: LICENSE_KEY, otherKey: OTHER_LICENSE_KEY, start: START })}\n`,
);

for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line) as Command;
  const answer = await worldOp(command).then(async (world) => {
    if (world !== null) {
      return world;
    }
    answered = "";
    try {
      const license = await licenseOp(command);
      return { ...snapshot(license), answered, error: null };
    } catch (error) {
      return { ...snapshot(clients.get(command.client ?? "")?.license), answered, error: failureOf(error) };
    }
  });
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}
await server.close();
await Promise.all(closers.map((close) => close()));
await rm(scratch, { recursive: true, force: true });
