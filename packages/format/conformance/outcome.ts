import type { ActivationState } from "@marquekey/format/verify";
import * as verifier from "@marquekey/format/verify";
import { COMPOSITE_ALGORITHM, type SignatureDomain, verify as verifyComposite } from "../src/composite.ts";
import { decodeBase64url } from "../src/encoding.ts";
import { publicKeyFromJwk } from "../src/keys.ts";
import { type Outcome, sortedByBytes } from "./compare.ts";
import type {
  BundleInput,
  CanonInput,
  CompositeInput,
  ConformanceVector,
  RequestInput,
  RevocationInput,
} from "./types.ts";

type Build = typeof verifier;
const { FormatError, RequestError } = verifier;

const NO_STATE = { maxIat: 0, maxIatBySub: {} };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function clockOf(now: unknown): number {
  if (now === undefined || now === null) {
    throw new FormatError("invalid_config");
  }
  return now as number;
}

async function bundleOutcome(build: Build, input: BundleInput): Promise<Outcome> {
  const { bundle, state, leafTyp, ...rest } = input;
  const options = { ...rest, now: clockOf(rest.now) };
  const { revocations, ...memory } = state ?? NO_STATE;
  if (leafTyp !== "license+jwt" && leafTyp !== "artifact-manifest+jwt") {
    throw new FormatError("invalid_config");
  }
  const verification =
    leafTyp === "license+jwt"
      ? await build.verifyBundle(bundle, { ...options, revocations, memory })
      : await build.verifyArtifactManifestBundle(bundle, { ...options, revocations, memory });
  const entitlements =
    "license" in verification
      ? {
          features: sortedByBytes(verification.features),
          limits: verification.limits,
          plan: verification.license.plan,
          sub: verification.license.sub,
          exp: verification.license.exp,
        }
      : { features: null, limits: null, plan: null, sub: verification.manifest.sub, exp: verification.manifest.exp };
  return {
    ...verification.state,
    ...entitlements,
    graceUntil: verification.graceUntil,
    warnings: sortedByBytes(verification.warnings),
    state: {
      maxIat: verification.memory.maxIat,
      maxSeenNow: verification.memory.maxSeenNow ?? 0,
      revocations: verification.revocations,
      maxIatBySub: verification.memory.maxIatBySub,
      maxPubByChannelName: verification.memory.maxPubByChannelName ?? {},
      recentReqs: [...(verification.memory.recentReqs ?? [])],
    },
  };
}

async function requestOutcome(build: Build, input: RequestInput): Promise<Outcome> {
  const { typ, channel, product, mod, seenHashes } = input;
  const token = textOf(input.token);
  const now = clockOf(input.now);
  const activation = input.activation === null ? ({} as ActivationState) : input.activation;
  const replay = seenHashes === undefined ? {} : { seenHashes };
  const stored = activation === undefined ? {} : { activation };
  const verifiers = {
    "activation-request+jwt": () =>
      build.verifyActivationRequest(token, { product, mode: mod, channel, now, ...replay, ...stored }),
    "refresh-request+jwt": () => build.verifyRefreshRequest(token, { product, channel, now, ...replay, ...stored }),
    "deactivation-request+jwt": () => build.verifyDeactivationRequest(token, { product, channel, now, ...replay }),
    "trial-request+jwt": () => build.verifyTrialRequest(token, { product, now }),
    "trial-claim+jwt": () => build.verifyTrialClaim(token, { product, now, ...replay }),
    "issuer-request+jwt": () => build.verifyIssuerRequest(token, { product, mode: mod, now, ...replay }),
  };
  if (!Object.hasOwn(verifiers, typ)) {
    throw new FormatError("invalid_config");
  }
  await verifiers[typ]();
  return { result: "ok" };
}

async function canonOutcome(build: Build, input: CanonInput): Promise<Outcome> {
  await build.verifyInstanceRequest({
    method: textOf(input.method),
    url: textOf(input.target),
    body: textOf(input.body),
    jwk: input.jwk,
    now: clockOf(input.timestamp),
    headers: {
      "Marquekey-Instance-Key": input.jkt,
      "Marquekey-Instance-License": input.license,
      "Marquekey-Instance-Timestamp": String(input.timestamp),
      "Marquekey-Instance-Nonce": input.nonce,
      "Marquekey-Instance-Signature": input.signature,
      "Marquekey-Instance-Epoch": String(input.epoch),
    },
  });
  return { result: "ok" };
}

async function revocationOutcome(build: Build, input: RevocationInput): Promise<Outcome> {
  const { token, roots, product, mod } = input;
  const state = input.state ?? undefined;
  if (state !== undefined && !isPlainObject(state)) {
    throw new FormatError("invalid_config");
  }
  const verification = await build.verifyRevocationList(token, {
    product,
    roots,
    mod,
    ...(state === undefined ? {} : { revocations: state.revocations }),
  });
  return {
    result: "ok",
    revoked: sortedByBytes(verification.revoked),
    warnings: sortedByBytes(verification.warnings),
    state: { revocations: verification.revocations },
  };
}

async function compositeOutcome(input: CompositeInput): Promise<Outcome> {
  if (input.alg !== COMPOSITE_ALGORITHM) {
    throw new FormatError("unsupported_alg");
  }
  const publicKey = publicKeyFromJwk(input.jwk);
  const message = decodeBase64url(textOf(input.message));
  await verifyComposite(publicKey, textOf(input.domain) as SignatureDomain, message, textOf(input.signature));
  return { result: "valid" };
}

export async function outcomeWith(build: Build, vector: ConformanceVector): Promise<Outcome> {
  try {
    if (!isPlainObject(vector.input as unknown)) {
      throw new FormatError("invalid_config");
    }
    switch (vector.kind) {
      case "bundle":
        return await bundleOutcome(build, vector.input as BundleInput);
      case "request":
        return await requestOutcome(build, vector.input as RequestInput);
      case "canon":
        return await canonOutcome(build, vector.input as CanonInput);
      case "revocation":
        return await revocationOutcome(build, vector.input as RevocationInput);
      case "composite":
        return await compositeOutcome(vector.input as CompositeInput);
      default:
        throw new FormatError("invalid_config");
    }
  } catch (error) {
    if (error instanceof FormatError || error instanceof RequestError) {
      const cause = error instanceof FormatError ? error.cause : undefined;
      return { result: "error", code: error.code, ...(cause === undefined ? {} : { cause }) };
    }
    return { result: "crash", message: String(error) };
  }
}

export function outcomeOf(vector: ConformanceVector): Promise<Outcome> {
  return outcomeWith(verifier, vector);
}
