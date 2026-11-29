import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { activationCodeHash, licenseKeyHash } from "@marquekey/format/sign";
import {
  type CompositeJwk,
  type DeactivationRequestClaims,
  RequestError,
  type VerifiedRequest,
  verifyActivationRequest,
  verifyDeactivationRequest,
  verifyInstanceRequest,
  verifyRefreshRequest,
  verifyTrialClaim,
  verifyTrialRequest,
} from "@marquekey/format/verify";
import { randomId, type TestLicense, type TestMode, TestSigner } from "./signer.ts";

const DAY = 86_400;

export type Route =
  | "activate"
  | "activation-links/redeem"
  | "refresh"
  | "heartbeat"
  | "deactivate"
  | "revocations"
  | "trial"
  | "trial/claim"
  | "trial/requests"
  | "artifacts/latest"
  | "artifacts/download"
  | "leases/checkout"
  | "leases/renew"
  | "leases/borrow"
  | "leases/release";

export interface Canned {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

export interface FakeServerOptions {
  product: string;
  mode?: TestMode;
  clock?: () => number;
  licenses?: Record<string, TestLicense>;
}

interface Activation {
  id: string;
  jwk: CompositeJwk;
  key: string;
  sub: string;
  epoch: number;
  bundle: string;
  isDeactivated: boolean;
}

export interface TrialOffer {
  available: boolean;
  days: number | null;
}

interface PendingTrial {
  jkt: string;
  jwk: CompositeJwk;
  epoch: number;
  key: string;
}

export interface FakeReleaseInput {
  slug: string;
  channel?: string;
  version?: string;
  publishedAt?: number;
  issuedAt?: number;
  expiresAt?: number;
  release?: string;
  files: Record<string, string>;
}

interface FakeFile {
  fileId: string;
  path: string;
  size: number;
  sha256: string;
  content: Buffer;
}

interface FakeRelease {
  manifest: string;
  slug: string;
  channel: string;
  publishedAt: number;
  files: FakeFile[];
}

export interface Received {
  route: Route;
  body: string;
  license?: string;
  epoch?: number;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function problem(code: string, status: number, extra: Record<string, unknown> = {}): Canned {
  return {
    status,
    body: JSON.stringify({
      code,
      message: `${code} message`,
      nextStep: `${code} next`,
      docUrl: `https://docs.marquekey.com/errors/${code}`,
      ...extra,
    }),
  };
}

function isClockError(error: unknown): boolean {
  return error instanceof RequestError && (error.code === "clock_skew" || error.code === "expired_request");
}

function headerOf(request: IncomingMessage, name: string): string {
  return String(request.headers[name]);
}

export class FakeServer {
  readonly calls: Received[] = [];
  readonly canned = new Map<Route, Canned>();
  readonly dropped = new Set<Route>();
  readonly lost = new Set<Route>();
  #held: { route: Route; gate: Promise<void> } | null = null;
  readonly licenses: Map<string, TestLicense>;
  readonly signer: TestSigner;
  serverStatus: "active" | "suspended" | "ended" | "revoked" = "active";
  reason: string | undefined;
  changed = false;
  renewAfterSeconds = DAY;
  revocation: string | null = null;
  trial: TrialOffer = { available: false, days: null };
  branding: Record<string, unknown> | null = null;
  readonly brandingRequests: string[] = [];
  links: Record<string, unknown> | null = null;
  readonly linksRequests: string[] = [];
  skewSeconds = 0;
  hangs = false;
  url = "";
  downloadUrl: string | null = null;
  stallFiles = false;
  pool: number | null = null;
  leaseSeconds = 3600;
  readonly latestRequests: string[] = [];
  readonly #leases = new Map<string, string>();
  readonly #releases: FakeRelease[] = [];
  readonly #activations = new Map<string, Activation>();
  readonly #trials = new Map<string, PendingTrial>();
  readonly #trialRequests = new Map<string, string>();
  readonly #codes = new Map<string, string>();
  readonly #offlineNonces = new Set<string>();
  readonly #clock: () => number;
  readonly #server = createServer((request, response) => {
    this.#handle(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error));
    });
  });

  private constructor(signer: TestSigner, clock: () => number, licenses: Record<string, TestLicense>) {
    this.signer = signer;
    this.#clock = clock;
    this.licenses = new Map(Object.entries(licenses));
  }

  static async start(options: FakeServerOptions): Promise<FakeServer> {
    const clock = options.clock ?? Date.now;
    const signer = await TestSigner.create({ product: options.product, mode: options.mode ?? "test", clock });
    const server = new FakeServer(signer, clock, options.licenses ?? {});
    await new Promise<void>((resolve) => server.#server.listen(0, "127.0.0.1", resolve));
    server.url = `http://127.0.0.1:${(server.#server.address() as AddressInfo).port}`;
    return server;
  }

  get product(): string {
    return this.signer.product;
  }

  get publicKey(): string {
    return this.signer.publicKey;
  }

  get now(): number {
    return Math.floor(this.#clock() / 1000) + this.skewSeconds;
  }

  epochOf(sub: string): number | undefined {
    return [...this.#activations.values()].find((activation) => activation.sub === sub)?.epoch;
  }

  acceptEpoch(sub: string, epoch: number): void {
    for (const activation of this.#activations.values()) {
      if (activation.sub === sub && !activation.isDeactivated) {
        activation.epoch = epoch;
      }
    }
  }

  isDeactivated(sub: string): boolean {
    return [...this.#activations.values()].some((activation) => activation.sub === sub && activation.isDeactivated);
  }

  hold(route: Route): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#held = { route, gate: promise };
    return () => resolve();
  }

  forget(): void {
    this.#activations.clear();
    this.#leases.clear();
  }

  async revoke(subs: string[], seq: number): Promise<string> {
    this.revocation = await this.signer.revokeIssuers(subs, { seq, at: new Date(this.now * 1000) });
    return this.revocation;
  }

  sign(instance: string, changes: TestLicense & { request?: string } = {}): Promise<string> {
    const [first] = this.licenses.values();
    return this.#signFor(instance, { ...first, ...changes });
  }

  async answerOffline(token: string): Promise<string> {
    const options = { product: this.product, channel: "file", now: this.now } as const;
    const deactivation = await verifyDeactivationRequest(token, options).catch(() => null);
    if (deactivation !== null) {
      return this.#deactivateOffline(deactivation);
    }
    const activation = await verifyActivationRequest(token, { ...options, mode: this.signer.mode }).catch(() => null);
    const verified = activation ?? (await verifyRefreshRequest(token, options));
    const key =
      activation === null
        ? this.#keyOfSub((verified.claims as { sub: string }).sub)
        : await this.#keyOf(activation.claims.lkh);
    if (key === undefined) {
      throw new Error("unknown license key");
    }
    const sub = this.#subOf(key);
    const bundle = await this.#signFor(verified.jkt, { ...this.licenses.get(key), request: verified.fingerprint });
    const { epoch } = verified.claims as { epoch: number };
    this.#activations.set(`${sub}|${verified.jkt}`, {
      id: randomId("act"),
      jwk: verified.claims.jwk,
      key,
      sub,
      epoch,
      bundle,
      isDeactivated: false,
    });
    return bundle;
  }

  async approveTrial(url: string, license: TestLicense = {}): Promise<string> {
    const id = new URLSearchParams(new URL(url).hash.slice(1)).get("id") ?? "";
    const token = this.#trialRequests.get(id);
    if (token === undefined) {
      throw new Error("unknown trial request");
    }
    this.#trialRequests.delete(id);
    const { claims, jkt } = await verifyTrialRequest(token, { product: this.product, now: this.now });
    const key = `mk_lic_${this.signer.mode}_trial-${this.#trials.size + 1}`;
    const [first] = this.licenses.values();
    this.licenses.set(key, {
      ...first,
      licenseId: randomId("lic"),
      term: { kind: "trial" },
      ...license,
    });
    this.#trials.set(claims.nonce, { jkt, jwk: claims.jwk, epoch: claims.epoch, key });
    return key;
  }

  async issueActivationCode(code: string, licenseKey?: string): Promise<void> {
    const [first] = this.licenses.keys();
    const key = licenseKey ?? first;
    if (key === undefined) {
      throw new Error("the fake server has no license for the code");
    }
    this.#codes.set(await activationCodeHash(code), key);
  }

  async publishRelease(input: FakeReleaseInput): Promise<FakeRelease> {
    const files = Object.entries(input.files).map(([path, text]) => {
      const content = Buffer.from(text);
      const sha256 = createHash("sha256").update(content).digest("hex");
      return { fileId: randomId("arf"), path, size: content.byteLength, sha256, content };
    });
    const channel = input.channel ?? "stable";
    const publishedAt = input.publishedAt ?? this.now;
    const manifest = await this.signer.signManifest({
      release: input.release ?? randomId("art"),
      slug: input.slug,
      channel,
      version: input.version ?? "1.0.0",
      publishedAt,
      ...(input.issuedAt === undefined ? {} : { issuedAt: input.issuedAt }),
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      files: files.map(({ path, size, sha256 }) => ({ path, size, sha256 })),
    });
    const release = { manifest, slug: input.slug, channel, publishedAt, files };
    this.#releases.push(release);
    return release;
  }

  yankRelease(release: FakeRelease): void {
    this.#releases.splice(this.#releases.indexOf(release), 1);
  }

  tamperFile(release: FakeRelease, path: string, change: (content: Buffer) => Buffer): void {
    const file = release.files.find((candidate) => candidate.path === path);
    if (file === undefined) {
      throw new Error(`the release has no file ${path}`);
    }
    file.content = change(file.content);
  }

  received(route: Route): Received[] {
    return this.calls.filter((call) => call.route === route);
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.#server.closeAllConnections();
      this.#server.close(() => resolve());
    });
  }

  #deactivateOffline(verified: VerifiedRequest<DeactivationRequestClaims>): string {
    const { sub, epoch, nonce } = verified.claims;
    const activation = this.#activations.get(`${sub}|${verified.jkt}`);
    if (activation === undefined) {
      throw new Error("activation_not_found");
    }
    if (epoch !== activation.epoch) {
      throw new RequestError("epoch_conflict");
    }
    if (this.#offlineNonces.has(nonce)) {
      throw new RequestError("replayed_request");
    }
    this.#offlineNonces.add(nonce);
    activation.isDeactivated = true;
    this.#leases.delete(`${sub}|${verified.jkt}`);
    return sub;
  }

  #timestamps(): { renewAfter: string; serverTime: string } {
    return {
      renewAfter: new Date((this.now + this.renewAfterSeconds) * 1000).toISOString(),
      serverTime: new Date(this.now * 1000).toISOString(),
    };
  }

  #clockSkew(): Canned {
    return problem("clock_skew", 401, { serverTime: new Date(this.now * 1000).toISOString() });
  }

  #signFor(instance: string, license: TestLicense & { request?: string }): Promise<string> {
    return this.signer.signLicense({
      ...license,
      instance,
      server: this.url,
      issuedAt: license.issuedAt ?? new Date(this.now * 1000),
    });
  }

  #subOf(key: string): string {
    return this.licenses.get(key)?.licenseId ?? "lic_test";
  }

  #keyOfSub(sub: string): string | undefined {
    return [...this.licenses.keys()].find((key) => this.#subOf(key) === sub);
  }

  async #keyOf(lkh: string | undefined): Promise<string | undefined> {
    for (const key of this.licenses.keys()) {
      if (lkh === (await licenseKeyHash(key))) {
        return key;
      }
    }
    return undefined;
  }

  async #activate(body: string, viaCode = false): Promise<Canned> {
    const { request } = JSON.parse(body) as { request: string };
    const verified = await verifyActivationRequest(request, {
      product: this.product,
      mode: this.signer.mode,
      channel: "network",
      now: this.now,
    }).catch((error: unknown) => {
      if (isClockError(error)) {
        return null;
      }
      throw error;
    });
    if (verified === null) {
      return this.#clockSkew();
    }
    const { alc } = verified.claims;
    const key = viaCode ? this.#codes.get(alc ?? "") : await this.#keyOf(verified.claims.lkh);
    if (key === undefined) {
      return viaCode ? problem("activation_code_invalid", 422) : problem("invalid_license_key", 401);
    }
    const sub = this.#subOf(key);
    const { epoch, takeover } = verified.claims;
    const id = `${sub}|${verified.jkt}`;
    const existing = this.#activations.get(id);
    const isLive = existing !== undefined && !existing.isDeactivated;
    if (isLive && (takeover ? epoch <= existing.epoch : epoch !== existing.epoch)) {
      return problem("epoch_conflict", 409);
    }
    if (viaCode && alc !== undefined) {
      this.#codes.delete(alc);
    }
    if (!this.#takesSeat(id)) {
      return problem("pool_exhausted", 409);
    }
    const bundle = await this.#signFor(verified.jkt, {
      ...this.licenses.get(key),
      ...this.#leaseTerms(this.leaseSeconds),
      request: verified.fingerprint,
    });
    const activationId = isLive ? existing.id : randomId("act");
    this.#activations.set(id, {
      id: activationId,
      jwk: verified.claims.jwk,
      key,
      sub,
      epoch,
      bundle,
      isDeactivated: false,
    });
    return {
      status: isLive ? 200 : 201,
      body: JSON.stringify({ activationId, bundle, ...this.#timestamps() }),
    };
  }

  #takesSeat(id: string): boolean {
    if (this.pool === null) {
      return true;
    }
    if (!this.#leases.has(id) && this.#leases.size >= this.pool) {
      return false;
    }
    this.#leases.set(id, this.#leases.get(id) ?? randomId("lea"));
    return true;
  }

  #leaseTerms(seconds: number): TestLicense {
    return this.pool === null ? {} : { graceSeconds: 0, expiresAt: new Date((this.now + seconds) * 1000) };
  }

  async #lease(route: Route, id: string, activation: Activation, request: { fingerprint: string; body: string }) {
    const leaseId = this.#leases.get(id);
    if (route === "leases/release") {
      this.#leases.delete(id);
      const releasedAt = new Date(this.now * 1000).toISOString();
      return leaseId === undefined
        ? problem("lease_not_found", 404)
        : { status: 200, body: JSON.stringify({ leaseId, releasedAt }) };
    }
    if (route === "leases/renew" && leaseId === undefined) {
      return problem("lease_not_found", 404);
    }
    if (!this.#takesSeat(id)) {
      return problem("pool_exhausted", 409);
    }
    const { seconds } = JSON.parse(request.body || "{}") as { seconds?: number };
    const life = route === "leases/borrow" ? (seconds ?? this.leaseSeconds) : this.leaseSeconds;
    activation.bundle = await this.#signFor(id.slice(id.indexOf("|") + 1), {
      ...(this.licenses.get(activation.key) ?? { licenseId: activation.sub }),
      ...this.#leaseTerms(life),
      request: request.fingerprint,
    });
    return {
      status: 200,
      body: JSON.stringify({
        leaseId: this.#leases.get(id),
        bundle: activation.bundle,
        expiresAt: new Date((this.now + life) * 1000).toISOString(),
        ...this.#timestamps(),
      }),
    };
  }

  #checkIn(route: Route, activation: Activation, epoch: number): Record<string, unknown> {
    if (activation.isDeactivated) {
      return { serverStatus: "ended", reason: "deactivated" };
    }
    if (epoch < activation.epoch) {
      return { serverStatus: "revoked", reason: "superseded", serverEpoch: activation.epoch };
    }
    if (epoch > activation.epoch) {
      return { serverStatus: "active", reason: "epoch_conflict" };
    }
    const hasBundle = route === "refresh" && (this.serverStatus === "active" || this.serverStatus === "suspended");
    return {
      serverStatus: this.serverStatus,
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      ...(hasBundle ? { bundle: activation.bundle } : {}),
    };
  }

  #latestRelease(request: IncomingMessage): Canned {
    this.latestRequests.push(request.url ?? "");
    const query = new URL(`${this.url}${request.url}`).searchParams;
    const channel = query.get("channel") ?? "stable";
    const found = this.#releases.findLast(
      (release) => release.slug === query.get("slug") && release.channel === channel,
    );
    if (found === undefined) {
      return problem("not_found", 404);
    }
    const files = found.files.map(({ fileId, path, size, sha256 }) => ({ fileId, path, size, sha256 }));
    return { status: 200, body: JSON.stringify({ manifest: found.manifest, files }) };
  }

  #signedUrl(request: IncomingMessage): Canned {
    const fileId = (request.url ?? "").split("/").at(-2);
    const expiresAt = new Date((this.now + 300) * 1000).toISOString();
    const url = this.downloadUrl ?? `${this.url}/signed-files/${fileId}`;
    return { status: 200, body: JSON.stringify({ url, expiresAt }) };
  }

  #serveFile(path: string, response: ServerResponse): boolean {
    if (!path.startsWith("/signed-files/")) {
      return false;
    }
    const fileId = path.slice("/signed-files/".length);
    if (fileId === "redirect") {
      response.writeHead(302, { location: "https://elsewhere.example.com" }).end();
      return true;
    }
    const file = this.#releases.flatMap((release) => release.files).find((entry) => entry.fileId === fileId);
    if (file === undefined) {
      response.writeHead(404).end();
      return true;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" });
    if (this.stallFiles) {
      response.write(file.content.subarray(0, 1));
      return true;
    }
    const middle = Math.floor(file.content.byteLength / 2);
    response.write(file.content.subarray(0, middle));
    setTimeout(() => response.end(file.content.subarray(middle)), 5);
    return true;
  }

  async #signed(route: Route, request: IncomingMessage, body: string): Promise<Canned> {
    const id = `${headerOf(request, "marquekey-instance-license")}|${headerOf(request, "marquekey-instance-key")}`;
    const activation = this.#activations.get(id);
    if (activation === undefined) {
      return problem("activation_not_found", 404);
    }
    const verified = await verifyInstanceRequest({
      method: request.method ?? "",
      url: `${this.url}${request.url}`,
      body,
      headers: request.headers as Record<string, string>,
      jwk: activation.jwk,
      now: this.now,
    }).catch((error: unknown) => {
      if (isClockError(error)) {
        return null;
      }
      throw error;
    });
    if (verified === null) {
      return this.#clockSkew();
    }
    if (route === "artifacts/latest") {
      return this.#latestRelease(request);
    }
    if (route === "artifacts/download") {
      return this.#signedUrl(request);
    }
    if (route.startsWith("leases/")) {
      return this.#lease(route, id, activation, { fingerprint: verified.fingerprint, body });
    }
    if (route === "deactivate") {
      if (verified.epoch === activation.epoch) {
        activation.isDeactivated = true;
        this.#leases.delete(id);
      }
      return { status: 200, body: JSON.stringify({ deactivatedAt: new Date(this.now * 1000).toISOString() }) };
    }
    const isCurrent = !activation.isDeactivated && verified.epoch === activation.epoch;
    const isSigned = route === "refresh" && isCurrent && (this.serverStatus === "active" || this.changed);
    if (isSigned && this.serverStatus !== "revoked") {
      activation.bundle = await this.#signFor(verified.jkt, {
        ...(this.licenses.get(activation.key) ?? { licenseId: activation.sub }),
        ...this.#leaseTerms(this.leaseSeconds),
        ...(this.serverStatus === "active" ? { request: verified.fingerprint } : {}),
      });
    }
    return {
      status: 200,
      body: JSON.stringify({
        ...this.#checkIn(route, activation, verified.epoch),
        changed: isCurrent && (this.changed || (isSigned && this.serverStatus === "active")),
        ...this.#timestamps(),
        ...(this.revocation === null ? {} : { revocation: this.revocation }),
      }),
    };
  }

  #trialOffer(): Canned {
    const { available, days } = this.trial;
    const url = available ? `${this.url}/${this.product}/trial` : null;
    return { status: 200, body: JSON.stringify({ available, days: available ? days : null, url }) };
  }

  async #keepTrialRequest(body: string): Promise<Canned> {
    const { trialRequestBodySchema } = await import("@marquekey/contracts/instance");
    const parsed = trialRequestBodySchema.safeParse(JSON.parse(body));
    if (!parsed.success) {
      return problem("invalid_request", 422);
    }
    const { request, mode } = parsed.data;
    const verified = await verifyTrialRequest(request, { product: this.product, now: this.now }).catch(() => null);
    if (verified === null) {
      return problem("invalid_request", 422);
    }
    if (!this.trial.available || mode !== this.signer.mode) {
      return problem("trials_disabled", 404);
    }
    const id = randomId("trq");
    this.#trialRequests.set(id, request);
    return { status: 201, body: JSON.stringify({ url: `${this.url}/${this.product}/trial#id=${id}` }) };
  }

  async #claimTrial(body: string): Promise<Canned> {
    const { claim } = JSON.parse(body) as { claim: string };
    const verified = await verifyTrialClaim(claim, { product: this.product, now: this.now }).catch(() => null);
    const pending = verified === null ? undefined : this.#trials.get(verified.claims.nonce);
    if (verified === null || pending === undefined || pending.jkt !== verified.jkt) {
      return problem("trial_pending", 404);
    }
    const sub = this.#subOf(pending.key);
    const id = `${sub}|${pending.jkt}`;
    const existing = this.#activations.get(id);
    const bundle = await this.#signFor(pending.jkt, {
      ...this.licenses.get(pending.key),
      request: verified.fingerprint,
    });
    const activationId = existing?.id ?? randomId("act");
    this.#activations.set(id, {
      id: activationId,
      jwk: pending.jwk,
      key: pending.key,
      sub,
      epoch: pending.epoch,
      bundle,
      isDeactivated: false,
    });
    return { status: 200, body: JSON.stringify({ activationId, bundle, ...this.#timestamps() }) };
  }

  async #answer(route: Route, request: IncomingMessage, body: string): Promise<Canned> {
    const canned = this.canned.get(route);
    if (canned !== undefined) {
      return canned;
    }
    if (route === "trial") {
      return this.#trialOffer();
    }
    if (route === "trial/claim") {
      return this.#claimTrial(body);
    }
    if (route === "trial/requests") {
      return this.#keepTrialRequest(body);
    }
    if (route === "activate" || route === "activation-links/redeem") {
      return this.#activate(body, route === "activation-links/redeem");
    }
    if (route === "revocations") {
      return this.revocation === null ? { status: 204 } : { status: 200, body: this.revocation };
    }
    return this.#signed(route, request, body);
  }

  #servePublic(path: string, request: IncomingMessage, response: ServerResponse): boolean {
    const isBranding = path.startsWith("/v1/public/products/") && path.endsWith("/branding");
    if (!isBranding && path !== "/v1/public/links") {
      return false;
    }
    const answer = isBranding ? this.branding : this.links;
    (isBranding ? this.brandingRequests : this.linksRequests).push(request.url ?? "");
    if (this.hangs) {
      return true;
    }
    response.writeHead(answer === null ? 404 : 200, { "content-type": "application/json" });
    response.end(answer === null ? problem("not_found", 404).body : JSON.stringify(answer));
    return true;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request);
    const path = (request.url ?? "").split("?")[0] ?? "";
    if (this.#servePublic(path, request, response) || this.#serveFile(path, response)) {
      return;
    }
    const isTrialOffer = path.startsWith("/v1/public/products/") && path.endsWith("/trial");
    const isDownload = path.startsWith("/v1/instance/artifacts/") && path.endsWith("/download");
    const instanceRoute = isDownload ? "artifacts/download" : path.replace("/v1/instance/", "");
    const route = (isTrialOffer ? "trial" : instanceRoute) as Route;
    const license = request.headers["marquekey-instance-license"];
    const epoch = request.headers["marquekey-instance-epoch"];
    this.calls.push({
      route,
      body,
      ...(typeof license === "string" ? { license } : {}),
      ...(typeof epoch === "string" ? { epoch: Number(epoch) } : {}),
    });
    if (this.hangs || this.dropped.has(route)) {
      if (!this.hangs) {
        response.destroy();
      }
      return;
    }
    const answer = await this.#answer(route, request, body);
    const held = this.#held;
    if (held?.route === route) {
      this.#held = null;
      await held.gate;
    }
    if (this.lost.has(route)) {
      response.destroy();
      return;
    }
    response.writeHead(answer.status, { "content-type": "application/json", ...answer.headers });
    response.end(answer.body);
  }
}

export { problem };
