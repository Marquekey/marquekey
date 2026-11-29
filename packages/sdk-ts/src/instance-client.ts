import {
  type CreatedRequest,
  createActivationRequest,
  createTrialClaim,
  createTrialRequest,
  instanceRequestFingerprint,
  type LicenseCredential,
  licenseKeyHash,
  signInstanceRequest,
} from "@marquekey/format/sign";
import { CLOCK_TOLERANCE_SECONDS } from "@marquekey/format/verify";
import type { Config } from "./config.ts";
import { invalidConfig, sdkError } from "./errors.ts";
import {
  type Activated,
  type Destination,
  type Reply,
  readActivated,
  rejection,
  send,
  skewedServerTime,
} from "./http.ts";
import type { SignedTarget } from "./pending.ts";
import { createRelayRequest, isRelayReply, type RelayRequest, relayedRequestOf } from "./relay.ts";
import type { Identity } from "./state.ts";

const JSON_HEADERS = { "content-type": "application/json" };

export function keyHashOf(key: string): Promise<string> {
  return Promise.resolve(key)
    .then(licenseKeyHash)
    .catch(() => {
      throw sdkError("invalid_license_key");
    });
}

export interface ActivationInput {
  lkh: string;
  epoch: number;
  takeover: boolean;
}

export class InstanceClient {
  readonly #config: Config;
  readonly #identity: Identity;
  readonly #onSkew: () => void;
  readonly #onRequest: (fingerprint: string) => Promise<void>;
  readonly #onRelay: (server: string, isRelay: boolean) => Promise<void>;
  #skewSeconds = 0;

  constructor(setup: {
    config: Config;
    identity: Identity;
    onSkew: () => void;
    onRequest: (fingerprint: string) => Promise<void>;
    onRelay: (server: string, isRelay: boolean) => Promise<void>;
  }) {
    this.#config = setup.config;
    this.#identity = setup.identity;
    this.#onSkew = setup.onSkew;
    this.#onRequest = setup.onRequest;
    this.#onRelay = setup.onRelay;
  }

  get key() {
    return { jwk: this.#identity.jwk, privateKey: this.#identity.privateKey };
  }

  get #report(): { version?: string } {
    const { version } = this.#config;
    return version === undefined ? {} : { version };
  }

  get #now(): number {
    return Math.floor(this.#config.clock() / 1000);
  }

  get signingTime(): number {
    return this.#now + this.#skewSeconds;
  }

  async #withClockRetry(run: (at: number) => Promise<Reply>): Promise<Reply> {
    const sentAt = this.signingTime;
    const reply = await run(sentAt);
    const serverTime = skewedServerTime(reply);
    if (serverTime === null) {
      return reply;
    }
    this.#skewSeconds = serverTime - this.#now;
    if (Math.abs(this.#skewSeconds) > CLOCK_TOLERANCE_SECONDS) {
      this.#onSkew();
    }
    return run(this.signingTime);
  }

  activate(server: string, input: ActivationInput, destination: Destination): Promise<Activated> {
    const url = `${server}/v1/instance/activate`;
    return this.#requestActivation({ server, url }, { licenseKeyHash: input.lkh }, input, destination);
  }

  redeemActivationCode(server: string, code: string, epoch: number, destination: Destination): Promise<Activated> {
    const url = `${server}/v1/instance/activation-links/redeem`;
    return this.#requestActivation({ server, url }, { activationCode: code }, { epoch, takeover: false }, destination);
  }

  async #requestActivation(
    endpoint: { server: string; url: string },
    credential: LicenseCredential,
    input: Pick<ActivationInput, "epoch" | "takeover">,
    destination: Destination,
  ): Promise<Activated> {
    const reply = await this.#withClockRetry(async (at) => {
      const { token, fingerprint } = await createActivationRequest({
        key: this.key,
        product: this.#config.product,
        mode: this.#config.mode,
        credential,
        epoch: input.epoch,
        takeover: input.takeover,
        ...this.#report,
        now: at,
      }).catch(() => {
        throw invalidConfig("product");
      });
      await this.#onRequest(fingerprint);
      const init = { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ request: token }) };
      return send(endpoint.url, init, destination);
    });
    await this.noteRelay(endpoint.server, reply);
    if (reply.status !== 200 && reply.status !== 201) {
      throw rejection(reply);
    }
    return readActivated(reply);
  }

  async noteRelay(server: string, reply: Reply): Promise<void> {
    const isRelay = isRelayReply(reply);
    if (isRelay || reply.status < 500) {
      await this.#onRelay(server, isRelay);
    }
  }

  async relayPost(
    server: string,
    target: SignedTarget,
    request: RelayRequest,
    destination: Destination,
  ): Promise<Reply> {
    let sent = "";
    const reply = await this.#withClockRetry(async (at) => {
      const context = { product: this.#config.product, now: at, target, ...this.#report };
      const created = await createRelayRequest(this.key, context, request).catch(() => {
        throw invalidConfig("product");
      });
      sent = created.fingerprint;
      const { usage } = request;
      const body = JSON.stringify({ request: created.token, ...(usage === undefined ? {} : { usage }) });
      return send(
        `${server}/v1/instance/${request.route}`,
        { method: "POST", headers: JSON_HEADERS, body },
        destination,
      );
    });
    await this.noteRelay(server, reply);
    const queued = relayedRequestOf(reply) ?? (reply.status === 200 ? sent : undefined);
    if (request.route !== "deactivate" && queued !== undefined) {
      await this.#onRequest(queued);
    }
    return reply;
  }

  trialRequest(input: { epoch: number; returnUrl: string; email?: string }): Promise<CreatedRequest> {
    return createTrialRequest({
      key: this.key,
      product: this.#config.product,
      epoch: input.epoch,
      returnUrl: input.returnUrl,
      ...(input.email === undefined ? {} : { email: input.email }),
      now: this.signingTime,
    }).catch(() => {
      throw invalidConfig("returnUrl");
    });
  }

  async claimTrial(server: string, nonce: string, destination: Destination): Promise<Activated> {
    const reply = await this.#withClockRetry(async (at) => {
      const created = await createTrialClaim({ key: this.key, product: this.#config.product, nonce, now: at }).catch(
        () => {
          throw invalidConfig("product");
        },
      );
      await this.#onRequest(created.fingerprint);
      const init = { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ claim: created.token }) };
      return send(`${server}/v1/instance/trial/claim`, init, destination);
    });
    if (reply.status !== 200) {
      throw rejection(reply);
    }
    return readActivated(reply);
  }

  signedGet(target: SignedTarget, path: string, destination: Destination): Promise<Reply> {
    const url = `${target.src}/v1/instance/${path}`;
    return this.#withClockRetry(async (at) => {
      const headers = await signInstanceRequest({
        method: "GET",
        url,
        body: "",
        license: target.sub,
        epoch: target.epoch,
        jwk: this.#identity.jwk,
        privateKey: this.#identity.privateKey,
        now: at,
      });
      return send(url, { method: "GET", headers }, destination);
    });
  }

  signedPost(
    target: SignedTarget,
    request: { path: string; body: unknown; isBound: boolean },
    destination: Destination,
  ): Promise<Reply> {
    const url = `${target.src}/v1/instance/${request.path}`;
    const text = JSON.stringify(request.body);
    return this.#withClockRetry(async (at) => {
      const headers = await signInstanceRequest({
        method: "POST",
        url,
        body: text,
        license: target.sub,
        epoch: target.epoch,
        jwk: this.#identity.jwk,
        privateKey: this.#identity.privateKey,
        now: at,
      });
      if (request.isBound) {
        await this.#onRequest(await instanceRequestFingerprint({ method: "POST", url, body: text, headers }));
      }
      return send(url, { method: "POST", headers: { ...headers, ...JSON_HEADERS }, body: text }, destination);
    });
  }
}
