import {
  type AcceptedRelease,
  acceptedRelease,
  channelToAsk,
  fileToInstall,
  installFile,
  isStale,
  latestPath,
  manifestFailure,
  readDownload,
  readRelease,
} from "./artifacts.ts";
import { fetchBranding, parseBranding } from "./branding.ts";
import { type Config, configOf, serverUrlOf } from "./config.ts";
import { loadContracts } from "./contracts.ts";
import {
  type Accepted,
  stateAt,
  type Verified,
  type VerifiedManifest,
  verifyDocument,
  verifyManifest,
} from "./document.ts";
import { FeatureNotLicensedError, invalidConfig, MarquekeyError, sdkError } from "./errors.ts";
import {
  borrowSeconds,
  isDocumentRoute,
  LEASE_NOT_FOUND,
  type LeaseOperation,
  leaseKindAfter,
  leasePath,
  POOL_EXHAUSTED,
  readLease,
  readReleased,
  withDocumentLease,
  withLease,
  withoutLeaseKind,
  withPoolExhausted,
  withReleased,
} from "./floating.ts";
import {
  type Activated,
  type CheckIn,
  type Destination,
  fetchTrialOffer,
  isTransient,
  postTrialRequest,
  readCheckIn,
  rejection,
  type TrialOffer,
} from "./http.ts";
import { type ActivationInput, InstanceClient, keyHashOf } from "./instance-client.ts";
import { fetchLinks, type ProductLinks, parseLinks, upgradeLinkFor } from "./links.ts";
import { metadataMatches } from "./metadata.ts";
import { createOfflineRequest, withInstalledFile, withRequest } from "./offline.ts";
import { type SignedTarget, targetOf, withoutPending, withPending } from "./pending.ts";
import { isRelayRoute, REQUEST_EXPIRED_REASON, relayOf, withRelay } from "./relay.ts";
import { fetchRevocations, mergeRevocations, newestPerRoot } from "./revocations.ts";
import { Scheduler } from "./scheduler.ts";
import { type Identity, isDeepEqual, openIdentity, type SavedState } from "./state.ts";
import { defaultStorage } from "./storage.ts";
import { type Build, openState, StateStore } from "./store.ts";
import type {
  Branding,
  CatalogTypes,
  CheckUpdateOptions,
  License,
  LicenseDetails,
  LicenseInstance,
  LicenseState,
  LicenseStorage,
  LoadOptions,
  OfflineRequestKind,
  OfflineRequestOptions,
  RefreshTrigger,
  ServerStatus,
  TrialAvailability,
  TrialUrlOptions,
  Update,
} from "./types.ts";
import { withUsage } from "./usage.ts";
import type { OnWarning, SdkWarningCode } from "./warnings.ts";

const REFRESH_BACKOFF_SECONDS = 60;
const HEARTBEAT_RETRY_SECONDS = 60;
const REVOCATIONS_RETRY_SECONDS = 60;
const BRANDING_RETRY_SECONDS = 60;
const REACTIVATION_MIN_SECONDS = 60;
const ACTIVATION_CODE_SEPARATORS = /[\s-]/g;

interface PolledCheckIn {
  error: unknown;
}

function confirmsEpoch(check: CheckIn): boolean {
  switch (check.serverStatus) {
    case "active":
      return check.reason === undefined || check.reason === "lease_not_found";
    case "suspended":
      return true;
    case "ended":
      return check.reason === "contract_ended";
    default:
      return false;
  }
}

function withoutDocument(saved: SavedState): SavedState {
  const {
    product,
    identity,
    epoch,
    memory,
    revocations,
    server,
    relay,
    pendingDeactivation,
    requestKeys,
    reactivateAfter,
    trialNonce,
    updateChannel,
    branding,
    links,
  } = saved;
  return {
    product,
    identity,
    epoch,
    memory,
    revocations,
    ...(server === undefined ? {} : { server }),
    ...(relay === undefined ? {} : { relay }),
    ...(trialNonce === undefined ? {} : { trialNonce }),
    ...(updateChannel === undefined ? {} : { updateChannel }),
    ...(branding === undefined ? {} : { branding }),
    ...(links === undefined ? {} : { links }),
    ...(reactivateAfter === undefined ? {} : { reactivateAfter }),
    ...(pendingDeactivation === undefined ? {} : { pendingDeactivation }),
    ...(requestKeys === undefined ? {} : { requestKeys }),
  };
}

function isoOf(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function detailsOf(accepted: Accepted): LicenseDetails {
  const { claims } = accepted;
  return {
    licenseId: claims.sub,
    plan: claims.plan,
    features: [...accepted.features],
    limits: { ...accepted.limits },
    issuedAt: isoOf(claims.iat),
    expiresAt: isoOf(claims.exp),
    graceUntil: isoOf(accepted.graceUntil),
    contractEndsAt: claims.cte === undefined ? null : isoOf(claims.cte),
    term: claims.term,
    customer: claims.cus_name === undefined ? null : { id: claims.cus, name: claims.cus_name },
    mode: claims.mod,
  };
}

function isSuperseded(saved: SavedState): boolean {
  return saved.serverStatus === "revoked" && saved.serverReason === "superseded";
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof MarquekeyError && error.code === code;
}

function asTakeoverRequired(error: unknown): unknown {
  return hasCode(error, "epoch_conflict") ? sdkError("takeover_required") : error;
}

class LicenseHandle<C extends CatalogTypes> implements License<C> {
  readonly #config: Config;
  readonly #onWarning: OnWarning;
  readonly #identity: Identity;
  readonly #store: StateStore;
  readonly #client: InstanceClient;
  readonly #listeners = new Set<(next: License<C>) => void>();
  readonly #warned = new Set<SdkWarningCode>();
  readonly #scheduler: Scheduler;
  #accepted: Accepted | null = null;
  #failure: string | null = null;
  #usage: Record<string, number> = {};
  #queue: Promise<unknown> = Promise.resolve();
  #snapshot = "";
  #revocationsDueAt = 0;
  #brandingDueAt = 0;
  #brandingParsed: { text: string; value: Branding | null } | null = null;
  #linksParsed: { text: string; value: ProductLinks | null } | null = null;
  #backoff: { until: number; error: unknown } | null = null;
  #unsubscribe: (() => void) | undefined;
  #isClosed = false;
  #release: AcceptedRelease | null = null;
  #isReleased = false;

  constructor(
    setup: { config: Config; storage: LicenseStorage; onWarning: OnWarning; identity: Identity },
    opened: Awaited<ReturnType<typeof openState>>,
  ) {
    this.#config = setup.config;
    this.#onWarning = setup.onWarning;
    this.#identity = setup.identity;
    this.#store = new StateStore(
      {
        storage: setup.storage,
        product: setup.config.product,
        onRebase: async () => {
          await this.#accept();
        },
      },
      opened,
    );
    this.#client = new InstanceClient({
      config: setup.config,
      identity: setup.identity,
      onSkew: () => this.#warn("clock_skew"),
      onRequest: (fingerprint) => this.#commit((saved) => withRequest(saved, fingerprint)),
      onRelay: (server, isRelay) => this.#commit((saved) => withRelay(saved, server, isRelay)),
    });
    this.#scheduler = new Scheduler(setup.config.clock, () => this.#tick());
  }

  async open(): Promise<void> {
    if (this.#config.devRootIgnored) {
      this.#warn("dev_root_ignored");
    }
    await this.#adopt();
    this.#snapshot = this.#snapshotOf();
    this.#unsubscribe = this.#store.subscribe(() => this.#onStored());
    this.#reschedule();
  }

  get #saved(): SavedState {
    return this.#store.saved;
  }

  get #now(): number {
    return Math.floor(this.#config.clock() / 1000);
  }

  get #relay(): string | undefined {
    return relayOf(this.#saved, this.#config.server);
  }

  get #isPaused(): boolean {
    return this.#saved.paused === true;
  }

  get state(): LicenseState {
    if (this.#accepted === null) {
      return "unlicensed";
    }
    const { state } = stateAt(this.#accepted, this.#now);
    return this.#isPaused && state !== "expired" ? "paused" : state;
  }

  get reason(): string | null {
    if (this.#accepted === null) {
      return this.#failure;
    }
    const { state, reason } = stateAt(this.#accepted, this.#now);
    return this.#isPaused && state !== "expired" ? "takeover_required" : reason;
  }

  get serverStatus(): ServerStatus | null {
    return this.#saved.serverStatus ?? null;
  }

  get serverReason(): string | null {
    return this.#saved.serverReason ?? null;
  }

  get instance(): LicenseInstance {
    return { id: this.#identity.jkt, epoch: this.#saved.epoch, activationId: this.#saved.activationId ?? null };
  }

  get details(): LicenseDetails | null {
    return this.#accepted === null ? null : detailsOf(this.#accepted);
  }

  get branding(): Branding | null {
    const text = this.#saved.branding;
    if (text === undefined) {
      return null;
    }
    if (this.#brandingParsed?.text !== text) {
      this.#brandingParsed = { text, value: parseBranding(text) };
    }
    return this.#brandingParsed.value;
  }

  get metadata(): C["metadata"] {
    return this.#accepted?.claims.meta as C["metadata"];
  }

  #isUsable(): boolean {
    const state = this.state;
    return state === "valid" || state === "grace" || state === "paused";
  }

  has(feature: C["feature"]): boolean {
    return this.#isUsable() && (this.#accepted?.features.includes(feature) ?? false);
  }

  limit(key: C["limit"]): number {
    const limits = this.#accepted?.limits;
    if (!this.#isUsable() || limits === undefined) {
      return 0;
    }
    return Object.hasOwn(limits, key) ? (limits[key] ?? 0) : Number.POSITIVE_INFINITY;
  }

  require(feature: C["feature"]): void {
    if (!this.has(feature)) {
      throw new FeatureNotLicensedError<C>(feature, this.upgradeUrl(feature));
    }
  }

  upgradeUrl(feature?: C["feature"]): string | null {
    const text = this.#saved.links;
    if (text !== undefined && this.#linksParsed?.text !== text) {
      this.#linksParsed = { text, value: parseLinks(text) };
    }
    return upgradeLinkFor(
      {
        links: text === undefined ? null : (this.#linksParsed?.value ?? null),
        salesContactUrl: this.branding?.links.salesContactUrl ?? null,
        configured: this.#config.upgradeUrl,
      },
      feature,
    );
  }

  onChange(cb: (next: License<C>) => void): () => void {
    this.#listeners.add(cb);
    return () => {
      this.#listeners.delete(cb);
    };
  }

  async refresh(_opts?: { reason?: RefreshTrigger }): Promise<License<C>> {
    await this.#run(async () => {
      if (!this.#hasRoots) {
        return;
      }
      const backoff = this.#backoff;
      if (backoff !== null && this.#now < backoff.until) {
        throw backoff.error;
      }
      const polled = await this.#pollRevocationsWhenDue();
      await this.#refreshBrandingWhenDue();
      await this.#settlePendingDeactivations();
      try {
        if (polled === null) {
          const check = await this.#checkIn("refresh");
          await this.#keepLease(check, { isExplicit: true });
        } else if (polled.error !== null) {
          throw polled.error;
        }
        this.#backoff = null;
      } catch (error) {
        if (isTransient(error)) {
          this.#backoff = { until: this.#now + REFRESH_BACKOFF_SECONDS, error };
        }
        throw error;
      }
    });
    return this;
  }

  async reload(): Promise<License<C>> {
    await this.#run(async () => {
      await this.#store.reload();
      await this.#adopt();
    });
    return this;
  }

  async markRestored(): Promise<void> {
    await this.#run(() =>
      this.#commit((saved) => (saved.paused === true ? null : { ...saved, epoch: saved.epoch + 1, paused: true })),
    );
  }

  async confirmTakeover(): Promise<License<C>> {
    this.#assertRoots();
    await this.#run(() => this.#takeover());
    return this;
  }

  async setServer(url: string | null): Promise<void> {
    const server = url === null ? undefined : serverUrlOf(url, "server");
    await this.#run(() => this.#commit((saved) => ({ ...saved, server })));
  }

  async activate(key: string, opts?: { takeover?: boolean; force?: boolean }): Promise<License<C>> {
    this.#assertRoots();
    await this.#run(() => this.#activate(key, { takeover: opts?.takeover === true, force: opts?.force === true }));
    return this;
  }

  async deactivate(): Promise<void> {
    await this.#run(() => this.#deactivate());
  }

  reportUsage(counters: Partial<Record<C["limit"], number>>): void {
    this.#usage = withUsage(this.#usage, counters);
  }

  async offlineRequest(kind: OfflineRequestKind, opts?: OfflineRequestOptions): Promise<string> {
    this.#assertRoots();
    return this.#run(() => this.#offlineRequest(kind, opts ?? {}));
  }

  async installBundle(text: string): Promise<License<C>> {
    this.#assertRoots();
    await this.#run(() => this.#installBundle(text));
    return this;
  }

  async borrow(seconds: number): Promise<License<C>> {
    this.#assertRoots();
    const asked = borrowSeconds(seconds);
    await this.#run(() => this.#lease(this.#leaseTarget(), "borrow", asked));
    return this;
  }

  async release(): Promise<void> {
    await this.#run(() => this.#releaseLease());
  }

  async checkUpdate(opts: CheckUpdateOptions): Promise<Update | null> {
    this.#assertRoots();
    return this.#run(() => this.#checkUpdate(opts));
  }

  async download(file: string, opts: { to: string }): Promise<void> {
    this.#assertRoots();
    const { release, entry, url } = await this.#run(() => this.#requestDownload(file));
    await installFile({ url, entry, to: opts.to }, this.#destination(new URL(url).origin));
    await this.#run(() => this.#rememberInstalled(release.bundle));
  }

  close(): void {
    this.#isClosed = true;
    this.#scheduler.stop();
    this.#listeners.clear();
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  async trialOffer(): Promise<TrialOffer | null> {
    const server = this.#saved.server ?? this.#config.server;
    if (server === undefined || !this.#hasRoots) {
      return null;
    }
    return fetchTrialOffer(
      server,
      { product: this.#config.product, mode: this.#config.mode },
      this.#destination(server),
    );
  }

  async trialAvailability(): Promise<TrialAvailability> {
    const offer = await this.trialOffer().catch(() => null);
    return offer?.available ? { available: true, days: offer.days } : { available: false, days: null };
  }

  async trialUrl(trial: TrialUrlOptions): Promise<string | null> {
    const offer = await this.trialOffer();
    if (!offer?.available || offer.url === null) {
      return null;
    }
    const storeUrl = offer.url;
    const server = this.#saved.server ?? this.#config.server;
    if (server === undefined) {
      return null;
    }
    return this.#run(async () => {
      const created = await this.#client.trialRequest({ ...trial, epoch: this.#saved.epoch });
      const body = { request: created.token, mode: this.#config.mode };
      const url = await postTrialRequest(server, body, this.#destination(server), storeUrl);
      await this.#commit((saved) => ({ ...saved, trialNonce: created.nonce }));
      return url;
    });
  }

  async claimTrial(): Promise<License<C>> {
    this.#assertRoots();
    await this.#run(async () => {
      const { trialNonce, epoch } = this.#saved;
      const server = this.#saved.server ?? this.#config.server;
      if (trialNonce === undefined) {
        throw invalidConfig("trialUrl");
      }
      if (server === undefined) {
        throw invalidConfig("server");
      }
      const activated = await this.#client.claimTrial(server, trialNonce, this.#destination(server));
      await this.#installActivation(activated, { epoch });
      await this.#commit((saved) => {
        const { trialNonce: _claimed, ...rest } = saved;
        return rest;
      });
    });
    return this;
  }

  async redeemActivationCode(code: string): Promise<License<C>> {
    this.#assertRoots();
    await this.#run(async () => {
      const server = this.#saved.server ?? this.#config.server;
      if (code.replace(ACTIVATION_CODE_SEPARATORS, "") === "") {
        throw invalidConfig("code");
      }
      if (server === undefined) {
        throw invalidConfig("server");
      }
      const { epoch } = this.#saved;
      const activated = await this.#client.redeemActivationCode(server, code, epoch, this.#destination(server));
      await this.#installActivation(activated, { epoch });
      await this.#commit((saved) => {
        const { lkh: _replaced, ...rest } = saved;
        return rest;
      });
    });
    return this;
  }

  get #hasRoots(): boolean {
    return this.#config.roots.length > 0;
  }

  #assertRoots(): void {
    if (!this.#hasRoots) {
      throw invalidConfig("publicKey");
    }
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #run<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await this.#serial(task);
    } finally {
      this.#notify();
      this.#reschedule();
    }
  }

  #warn(code: SdkWarningCode): void {
    if (this.#warned.has(code)) {
      return;
    }
    this.#warned.add(code);
    this.#onWarning({ code });
  }

  #warnAll(codes: readonly SdkWarningCode[]): void {
    for (const code of codes) {
      this.#warn(code);
    }
  }

  #snapshotOf(): string {
    return [this.state, this.reason, this.serverStatus, this.serverReason, this.#accepted?.claims.jti].join("|");
  }

  #notify(): void {
    const snapshot = this.#snapshotOf();
    if (snapshot === this.#snapshot) {
      return;
    }
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) {
      queueMicrotask(() => listener(this));
    }
  }

  #onStored(): void {
    if (this.#isClosed) {
      return;
    }
    this.#run(() => this.#store.catchUp()).catch(() => undefined);
  }

  #destination(src: string): Destination {
    const graceUntil = this.#accepted?.graceUntil;
    return { src, timeoutMs: this.#config.timeoutMs, ...(graceUntil === undefined ? {} : { graceUntil }) };
  }

  #commit(build: Build): Promise<void> {
    return this.#store.commit(build);
  }

  async #verify(
    bundle: string,
    saved: SavedState,
    options: { installed: boolean; fromFile?: boolean },
  ): Promise<Verified> {
    const verified = await verifyDocument(
      bundle,
      { ...this.#config, instance: this.#identity.jkt },
      { memory: saved.memory, revocations: saved.revocations, now: this.#now, ...options },
    );
    this.#warnAll(verified.warnings);
    if (!metadataMatches(verified.claims, this.#config.catalog)) {
      this.#warn("metadata_schema_mismatch");
    }
    if (verified.claims.mod === "dev") {
      this.#warn("dev_root_in_use");
    }
    return verified;
  }

  #assertNotExpired(verified: Verified): void {
    const { reason } = stateAt(verified, this.#now);
    if (verified.isExpired) {
      throw sdkError(reason ?? "license_expired", { date: new Date(verified.claims.exp * 1000).toISOString() });
    }
  }

  async #accept(): Promise<Verified | null> {
    const { bundle } = this.#saved;
    const verified =
      bundle === undefined || !this.#hasRoots
        ? null
        : await this.#verify(bundle, this.#saved, { installed: true }).catch((error: unknown) => {
            if (!(error instanceof MarquekeyError) || error.code === "invalid_config") {
              throw error;
            }
            return error;
          });
    if (verified instanceof MarquekeyError) {
      this.#accepted = null;
      this.#failure = verified.code;
      return null;
    }
    this.#accepted = verified;
    this.#failure = null;
    return verified;
  }

  async #adopt(): Promise<void> {
    const before = this.#saved;
    const verified = await this.#accept();
    if (verified === null || isDeepEqual(verified.stored, { memory: before.memory, revocations: before.revocations })) {
      return;
    }
    await this.#commit((saved) => (saved === before ? { ...saved, ...verified.stored } : null));
  }

  #renewal(renewAfter: number): Pick<SavedState, "renewAfter" | "renewSeconds"> {
    return { renewAfter, renewSeconds: Math.max(0, renewAfter - this.#now) };
  }

  async #requestActivation(input: ActivationInput): Promise<Activated> {
    const server = this.#saved.server ?? this.#config.server;
    if (server === undefined) {
      throw invalidConfig("server");
    }
    return this.#client.activate(server, input, this.#destination(server));
  }

  async #installActivation(activated: Activated, fields: { lkh?: string; epoch: number }): Promise<void> {
    const previous = this.#accepted;
    await this.#commit(async (saved) => {
      const verified = await this.#verify(activated.bundle, saved, { installed: false });
      this.#assertNotExpired(verified);
      const next: SavedState = {
        ...withDocumentLease(withoutDocument(saved), verified.claims.grace, "lease"),
        ...verified.stored,
        ...this.#renewal(activated.renewAfter),
        epoch: fields.epoch,
        ...(fields.lkh === undefined ? {} : { lkh: fields.lkh }),
        activationId: activated.activationId,
        bundle: activated.bundle,
        serverStatus: "active",
      };
      return withPending(next, previous, { sub: verified.claims.sub, epoch: saved.epoch });
    });
    await this.#adopt();
    await this.#refreshBrandingWhenDue();
    await this.#settlePendingDeactivations();
  }

  async #activate(key: string, options: { takeover: boolean; force: boolean }): Promise<void> {
    const lkh = await keyHashOf(key);
    const isSameActivation = !options.takeover && !options.force && this.#saved.lkh === lkh;
    if (isSameActivation && this.#isUsable()) {
      return;
    }
    const epoch = options.takeover ? await this.#takeoverEpoch() : this.#saved.epoch;
    const activated = await this.#requestActivation({ lkh, epoch, takeover: options.takeover }).catch(
      (error: unknown) => {
        throw options.takeover ? asTakeoverRequired(error) : error;
      },
    );
    await this.#installActivation(activated, { lkh, epoch });
  }

  async #takeoverEpoch(): Promise<number> {
    await this.#commit((saved) =>
      isSuperseded(saved)
        ? { ...saved, epoch: Math.max(saved.epoch, saved.serverEpoch ?? 0) + 1, serverEpoch: undefined }
        : null,
    );
    return this.#saved.epoch;
  }

  async #takeover(): Promise<void> {
    const { lkh } = this.#saved;
    if (lkh === undefined) {
      throw sdkError("invalid_license_key");
    }
    const epoch = await this.#takeoverEpoch();
    const activated = await this.#requestActivation({ lkh, epoch, takeover: true }).catch((error: unknown) => {
      if (!hasCode(error, "epoch_conflict")) {
        throw error;
      }
      return this.#requestActivation({ lkh, epoch, takeover: false }).catch(() => {
        throw asTakeoverRequired(error);
      });
    });
    await this.#installActivation(activated, { lkh, epoch });
  }

  #signedPost(
    target: SignedTarget,
    path: string,
    body: { version?: string; usage?: Record<string, number>; seconds?: number },
  ) {
    const relay = this.#relay;
    const request = { path, body, isBound: isDocumentRoute(path) };
    if (relay === undefined) {
      return this.#client.signedPost(target, request, this.#destination(target.src));
    }
    const destination = this.#destination(relay);
    return isRelayRoute(path)
      ? this.#client.relayPost(relay, target, { route: path, usage: body.usage }, destination)
      : this.#client.signedPost({ ...target, src: relay }, request, destination);
  }

  async #checkIn(kind: "refresh" | "heartbeat"): Promise<CheckIn | null> {
    const accepted = this.#accepted;
    if (accepted === null) {
      return null;
    }
    const isRelayed = this.#relay !== undefined;
    const sent = { kind, epoch: this.#saved.epoch, bundle: this.#saved.bundle, isRelayed };
    const usage = this.#usage;
    this.#usage = {};
    const keepUsage = () => {
      this.#usage = withUsage(usage, this.#usage);
    };
    const hasUsage = Object.keys(usage).length > 0;
    const { version } = this.#config;
    const body = {
      ...(version === undefined ? {} : { version }),
      ...(kind === "heartbeat" || hasUsage ? { usage } : {}),
    };
    const reply = await this.#signedPost(targetOf(accepted, sent.epoch), kind, body).catch((error: unknown) => {
      keepUsage();
      throw error;
    });
    if (reply.status === 200) {
      if (isRelayed) {
        keepUsage();
      }
      const check = readCheckIn(reply, kind);
      await this.#applyCheckIn(check, sent);
      return check;
    }
    if (reply.status === 429 || reply.status === 404 || reply.status >= 500) {
      keepUsage();
    }
    const error = rejection(reply);
    if (hasCode(error, "activation_not_found")) {
      await this.#reactivate(error);
      return null;
    }
    throw error;
  }

  async #reactivate(notFound: MarquekeyError): Promise<void> {
    const { lkh, epoch, reactivateAfter = 0, renewSeconds = 0 } = this.#saved;
    if (lkh === undefined || this.#now < reactivateAfter) {
      throw notFound;
    }
    const next = this.#now + Math.max(renewSeconds, REACTIVATION_MIN_SECONDS);
    await this.#commit((saved) => ({ ...saved, reactivateAfter: next }));
    const activated = await this.#requestActivation({ lkh, epoch, takeover: false });
    await this.#installActivation(activated, { lkh, epoch });
  }

  async #applyCheckIn(
    check: CheckIn,
    sent: { kind: "refresh" | "heartbeat"; epoch: number; bundle: string | undefined; isRelayed: boolean },
  ): Promise<void> {
    let failure: unknown = null;
    let isApplied = false;
    await this.#commit(async (saved) => {
      failure = null;
      isApplied = saved.epoch === sent.epoch && saved.bundle === sent.bundle;
      if (!isApplied) {
        return null;
      }
      let next: SavedState = {
        ...saved,
        ...this.#renewal(check.renewAfter),
        serverStatus: check.serverStatus,
        serverReason: check.reason,
        serverEpoch: check.serverEpoch,
        paused: !sent.isRelayed && confirmsEpoch(check) ? undefined : saved.paused,
      };
      if (check.revocation !== undefined) {
        const merged = await mergeRevocations([check.revocation], this.#config, next.revocations);
        this.#warnAll(merged.warnings);
        const issuerSub = this.#accepted?.issuerSub;
        const isDeferred =
          sent.kind === "heartbeat" && check.changed && issuerSub !== undefined && merged.revoked.includes(issuerSub);
        next = isDeferred ? next : { ...next, revocations: merged.revocations };
      }
      if (check.serverStatus === "revoked") {
        const { lkh, serverStatus, serverReason, serverEpoch } = next;
        return { ...withoutDocument(next), lkh, serverStatus, serverReason, serverEpoch };
      }
      if (check.bundle !== undefined && check.bundle !== next.bundle) {
        try {
          const verified = await this.#verify(check.bundle, next, { installed: false });
          next = verified.isExpired ? next : { ...next, bundle: check.bundle, ...verified.stored };
        } catch (error) {
          failure = error;
        }
      }
      return next;
    });
    if (!isApplied) {
      return;
    }
    await this.#adopt();
    if (failure !== null) {
      throw failure;
    }
    if (check.reason === "epoch_conflict") {
      throw sdkError("takeover_required");
    }
  }

  async #deactivate(): Promise<void> {
    const accepted = this.#accepted;
    if (accepted === null) {
      return;
    }
    if (this.#relay !== undefined) {
      await this.#commit((saved) => withPending(withoutDocument(saved), accepted, { sub: "", epoch: saved.epoch }));
      this.#accepted = null;
      this.#failure = null;
      await this.#settlePendingDeactivations();
      return;
    }
    const reply = await this.#signedPost(targetOf(accepted, this.#saved.epoch), "deactivate", {});
    if (reply.status !== 200) {
      throw rejection(reply);
    }
    await this.#commit((saved) => withoutDocument(saved));
    this.#accepted = null;
    this.#failure = null;
  }

  async #settlePendingDeactivations(): Promise<void> {
    for (const pending of this.#saved.pendingDeactivation ?? []) {
      const reply = await this.#signedPost(pending, "deactivate", {}).catch(() => null);
      if (reply?.status === 200 || reply?.status === 404) {
        await this.#commit((saved) => withoutPending(saved, pending.sub));
      }
    }
  }

  #licensedTarget(): SignedTarget {
    if (this.#accepted === null) {
      throw sdkError("invalid_license_key");
    }
    const target = targetOf(this.#accepted, this.#saved.epoch);
    return { ...target, src: this.#relay ?? target.src };
  }

  async #verifyManifest(bundle: string, saved: SavedState): Promise<VerifiedManifest> {
    const verified = await verifyManifest(bundle, this.#config, {
      memory: saved.memory,
      revocations: saved.revocations,
      now: this.#now,
    });
    this.#warnAll(verified.warnings);
    return verified;
  }

  async #checkUpdate(opts: CheckUpdateOptions): Promise<Update | null> {
    const target = this.#licensedTarget();
    const channel = channelToAsk(this.#saved.updateChannel, opts.channel);
    const reply = await this.#client.signedGet(target, latestPath(opts.slug, channel), this.#destination(target.src));
    if (reply.status !== 200) {
      const error = rejection(reply);
      if (reply.status === 404 && !hasCode(error, "activation_not_found")) {
        return null;
      }
      throw error;
    }
    const release = readRelease(reply);
    const verified = await this.#verifyManifest(release.manifest, this.#saved).catch((error: unknown) => {
      if (isStale(error)) {
        return null;
      }
      throw error;
    });
    if (verified === null) {
      return null;
    }
    if (Object.hasOwn(this.#saved.memory.maxIatBySub, verified.claims.sub)) {
      return null;
    }
    this.#release = acceptedRelease(release, verified, { slug: opts.slug, channel });
    return verified.claims;
  }

  async #requestDownload(file: string) {
    const release = this.#release;
    if (release === null) {
      throw invalidConfig("checkUpdate");
    }
    const target = this.#licensedTarget();
    const verified = await this.#verifyManifest(release.bundle, this.#saved);
    const failure = manifestFailure(verified);
    if (failure !== null) {
      throw failure;
    }
    const { entry, fileId } = fileToInstall(release, verified.claims, file);
    const path = `artifacts/${fileId}/download`;
    const reply = await this.#signedPost(target, path, {});
    if (reply.status !== 200) {
      throw rejection(reply);
    }
    return { release, entry, url: readDownload(reply) };
  }

  #rememberInstalled(bundle: string): Promise<void> {
    return this.#commit(async (saved) => {
      const verified = await this.#verifyManifest(bundle, saved);
      if (verified.expired !== null) {
        return null;
      }
      return { ...saved, ...verified.stored, updateChannel: saved.updateChannel ?? verified.claims.channel };
    });
  }

  async #offlineLkh(opts: OfflineRequestOptions): Promise<string> {
    const lkh = opts.key === undefined ? this.#saved.lkh : await keyHashOf(opts.key);
    if (lkh === undefined) {
      throw sdkError("invalid_license_key");
    }
    return lkh;
  }

  #offlineTarget(kind: OfflineRequestKind): SignedTarget | undefined {
    if (this.#accepted !== null) {
      return targetOf(this.#accepted, this.#saved.epoch);
    }
    return kind === "deactivation" ? this.#saved.pendingDeactivation?.[0] : undefined;
  }

  async #offlineRequest(kind: OfflineRequestKind, opts: OfflineRequestOptions): Promise<string> {
    const takeover = opts.takeover === true && kind !== "deactivation";
    const lkh = kind === "activation" ? await this.#offlineLkh(opts) : undefined;
    const epoch = takeover ? await this.#takeoverEpoch() : this.#saved.epoch;
    const target = kind === "activation" ? undefined : this.#offlineTarget(kind);
    const isCurrentDeactivation = kind === "deactivation" && this.#accepted !== null;
    const { created, text } = await createOfflineRequest({
      kind,
      takeover,
      key: this.#client.key,
      product: this.#config.product,
      mode: this.#config.mode,
      now: this.#client.signingTime,
      usage: this.#usage,
      ...(this.#config.version === undefined ? {} : { version: this.#config.version }),
      epoch,
      ...(lkh === undefined ? {} : { lkh }),
      ...(target === undefined ? {} : { target }),
    });
    await this.#commit((saved) => {
      const next = withRequest(saved, created.fingerprint, lkh);
      if (kind !== "deactivation" || target === undefined) {
        return next;
      }
      return isCurrentDeactivation ? withoutDocument(next) : withoutPending(next, target.sub);
    });
    if (isCurrentDeactivation) {
      this.#accepted = null;
      this.#failure = null;
    }
    return text;
  }

  async #installBundle(text: string): Promise<void> {
    if (this.#accepted !== null && text.trim() === this.#saved.bundle?.trim()) {
      return;
    }
    const previous = this.#accepted;
    await this.#commit(async (saved) => {
      const verified = await this.#verify(text, saved, { installed: false, fromFile: true });
      this.#assertNotExpired(verified);
      return withDocumentLease(withInstalledFile(saved, { verified, text, previous }), verified.claims.grace, "borrow");
    });
    await this.#adopt();
  }

  #leaseTarget(): SignedTarget {
    if (this.#accepted !== null) {
      return targetOf(this.#accepted, this.#saved.epoch);
    }
    const { released } = this.#saved;
    if (released === undefined) {
      throw sdkError("invalid_license_key");
    }
    return released;
  }

  async #lease(target: SignedTarget, operation: LeaseOperation, seconds?: number): Promise<void> {
    const sent = { epoch: this.#saved.epoch };
    const reply = await this.#signedPost(target, leasePath(operation), seconds === undefined ? {} : { seconds });
    if (reply.status !== 200) {
      const error = rejection(reply);
      if (hasCode(error, POOL_EXHAUSTED)) {
        await this.#commit(withPoolExhausted);
      }
      throw error;
    }
    const leased = readLease(reply);
    await this.#commit(async (saved) => {
      if (saved.epoch !== sent.epoch) {
        return null;
      }
      const verified = await this.#verify(leased.bundle, saved, { installed: false });
      this.#assertNotExpired(verified);
      const kind = leaseKindAfter(operation, saved.leaseKind);
      const renewal = this.#renewal(leased.renewAfter);
      return withLease({ ...saved, ...verified.stored }, { bundle: leased.bundle, kind, renewal });
    });
    this.#isReleased = false;
    await this.#adopt();
  }

  async #keepLease(check: CheckIn | null, options: { isExplicit: boolean }): Promise<number | null> {
    if (this.#relay !== undefined) {
      return null;
    }
    const accepted = this.#accepted;
    if (accepted === null) {
      const { released } = this.#saved;
      if (released !== undefined && (options.isExplicit || !this.#isReleased)) {
        await this.#lease(released, "checkout");
      }
      return null;
    }
    const target = targetOf(accepted, this.#saved.epoch);
    const kind = this.#saved.leaseKind;
    if (check?.reason === LEASE_NOT_FOUND) {
      if (kind !== undefined && this.#isUsable()) {
        return accepted.claims.exp;
      }
      await this.#lease(target, "checkout");
      return null;
    }
    if (options.isExplicit || kind === undefined || check?.serverStatus !== "active") {
      return null;
    }
    try {
      await this.#lease(target, "renew");
      return null;
    } catch (error) {
      if (hasCode(error, POOL_EXHAUSTED)) {
        return accepted.claims.exp;
      }
      if (hasCode(error, LEASE_NOT_FOUND)) {
        await this.#commit(withoutLeaseKind);
        return null;
      }
      throw error;
    }
  }

  async #releaseLease(): Promise<void> {
    const accepted = this.#accepted;
    if (accepted === null) {
      this.#isReleased = true;
      return;
    }
    const target = targetOf(accepted, this.#saved.epoch);
    const reply = await this.#signedPost(target, leasePath("release"), {});
    if (reply.status !== 200) {
      throw rejection(reply);
    }
    readReleased(reply);
    await this.#commit((saved) => withReleased(saved, target, withoutDocument(saved)));
    this.#accepted = null;
    this.#failure = null;
    this.#isReleased = true;
  }

  #serverTarget(): string | undefined {
    const accepted = this.#accepted;
    const source = accepted === null || accepted.issuerRevoked ? undefined : accepted.claims.src;
    return this.#relay ?? this.#config.server ?? source;
  }

  #linksTarget(): string | undefined {
    const relay = this.#relay;
    if (relay !== undefined) {
      return relay;
    }
    const accepted = this.#accepted;
    if (accepted !== null && !accepted.issuerRevoked) {
      return accepted.claims.src;
    }
    return this.#saved.server ?? this.#config.server;
  }

  async #refreshBrandingWhenDue(): Promise<void> {
    if (this.#now < this.#brandingDueAt) {
      return;
    }
    const target = this.#linksTarget();
    if (target === undefined) {
      return;
    }
    const { product, mode, locale } = this.#config;
    const destination = this.#destination(target);
    const [fetched, links] = await Promise.all([
      fetchBranding({ product, mode, ...(locale === undefined ? {} : { locale }) }, destination).catch(() => null),
      fetchLinks({ product, mode }, destination).catch(() => null),
    ]);
    this.#brandingDueAt =
      this.#now + (fetched === null && links === null ? BRANDING_RETRY_SECONDS : this.#renewalSeconds());
    const brandingChanged = fetched !== null && fetched !== this.#saved.branding;
    const linksChanged = links !== null && links !== this.#saved.links;
    if (brandingChanged || linksChanged) {
      await this.#commit((saved) => ({
        ...saved,
        ...(fetched === null ? {} : { branding: fetched }),
        ...(links === null ? {} : { links }),
      }));
    }
  }

  #renewalSeconds(): number {
    return Math.max(this.#saved.renewSeconds ?? 0, BRANDING_RETRY_SECONDS);
  }

  async #pollRevocations(): Promise<PolledCheckIn | null> {
    const accepted = this.#accepted;
    const target = this.#serverTarget();
    if (target === undefined) {
      return null;
    }
    const fetched = await fetchRevocations(this.#config, this.#destination(target), this.#saved.revocations);
    if (fetched === null) {
      return null;
    }
    this.#warnAll(fetched.warnings);
    if (isDeepEqual(fetched.revocations, this.#saved.revocations)) {
      return null;
    }
    const polled =
      accepted !== null && fetched.revoked.includes(accepted.issuerSub)
        ? await this.#checkIn("refresh").then(
            () => ({ error: null }),
            (error: unknown) => ({ error }),
          )
        : null;
    await this.#commit((saved) => ({ ...saved, revocations: newestPerRoot(saved.revocations, fetched.revocations) }));
    await this.#adopt();
    return polled;
  }

  async #pollRevocationsWhenDue(): Promise<PolledCheckIn | null> {
    if (this.#now < this.#revocationsDueAt) {
      return null;
    }
    const polled = await this.#pollRevocations().catch(() => null);
    this.#revocationsDueAt = Math.max(this.#saved.renewAfter ?? 0, this.#now + REVOCATIONS_RETRY_SECONDS);
    return polled;
  }

  async #tick(): Promise<void> {
    const retryAt = this.#now + HEARTBEAT_RETRY_SECONDS;
    const nextAt = await this.#serial(async () => {
      await this.#pollRevocationsWhenDue();
      await this.#refreshBrandingWhenDue();
      await this.#settlePendingDeactivations();
      const heartbeat = await this.#checkIn("heartbeat");
      const needsRefresh = heartbeat?.changed === true || heartbeat?.reason === REQUEST_EXPIRED_REASON;
      const check = needsRefresh && heartbeat?.serverStatus !== "revoked" ? await this.#checkIn("refresh") : heartbeat;
      const leaseAt = await this.#keepLease(check, { isExplicit: false });
      return Math.max(leaseAt ?? this.#saved.renewAfter ?? retryAt, retryAt);
    }).catch((error: unknown) => {
      if (hasCode(error, "takeover_required")) {
        return Math.max(this.#saved.renewAfter ?? retryAt, retryAt);
      }
      if (hasCode(error, "activation_not_found")) {
        return Math.max(this.#saved.reactivateAfter ?? retryAt, retryAt);
      }
      return retryAt;
    });
    this.#notify();
    this.#schedule(nextAt);
  }

  #reschedule(): void {
    this.#schedule(this.#saved.renewAfter ?? this.#now);
  }

  #schedule(at: number): void {
    const awaitsCheckout = this.#saved.released !== undefined && !this.#isReleased;
    const hasWork = this.#saved.bundle !== undefined || awaitsCheckout;
    if (this.#isClosed || !this.#config.autoRefresh || !hasWork || !this.#hasRoots) {
      this.#scheduler.stop();
      return;
    }
    this.#scheduler.at(at);
  }
}

export function warnDeveloper(warning: { code: string }): void {
  console.warn(`marquekey: ${warning.code}`);
}

async function openLicense<C extends CatalogTypes>(
  options: LoadOptions,
  build: { devRootAllowed: boolean },
): Promise<LicenseHandle<C>> {
  await loadContracts();
  const config = await configOf(options, build.devRootAllowed);
  const storage = config.storage ?? defaultStorage(config.product);
  const opened = await openState(storage, config.product).catch((error: unknown) => {
    throw error instanceof MarquekeyError ? error : invalidConfig("storage", error);
  });
  const identity = await openIdentity(opened.saved.identity);
  const onWarning = config.onWarning ?? warnDeveloper;
  const license = new LicenseHandle<C>({ config, storage, onWarning, identity }, opened);
  await license.open();
  return license;
}

export function loadLicense<C extends CatalogTypes = CatalogTypes>(
  options: LoadOptions,
  build: { devRootAllowed: boolean },
): Promise<License<C>> {
  return openLicense<C>(options, build);
}

async function withLicense<T>(
  options: LoadOptions,
  build: { devRootAllowed: boolean },
  use: (license: LicenseHandle<CatalogTypes>) => Promise<T>,
): Promise<T> {
  const license = await openLicense(options, build);
  try {
    return await use(license);
  } finally {
    license.close();
  }
}

export function trialAvailable(options: LoadOptions, build: { devRootAllowed: boolean }): Promise<TrialAvailability> {
  return withLicense(options, build, (license) => license.trialAvailability());
}

export function trialUrl(
  options: LoadOptions,
  trial: TrialUrlOptions,
  build: { devRootAllowed: boolean },
): Promise<string | null> {
  return withLicense(options, build, (license) => license.trialUrl(trial));
}

export async function redeemActivationCode<C extends CatalogTypes = CatalogTypes>(
  options: LoadOptions,
  code: string,
  build: { devRootAllowed: boolean },
): Promise<License<C>> {
  const license = await openLicense<C>(options, build);
  try {
    return await license.redeemActivationCode(code);
  } catch (error) {
    license.close();
    throw error;
  }
}

export async function claimTrial<C extends CatalogTypes = CatalogTypes>(
  options: LoadOptions,
  build: { devRootAllowed: boolean },
): Promise<License<C>> {
  const license = await openLicense<C>(options, build);
  try {
    return await license.claimTrial();
  } catch (error) {
    license.close();
    throw error;
  }
}
