import {
  COUNTER_RULE,
  currentTime,
  fail,
  type MapValueRule,
  readCeilingFeatures,
  readId,
  readInteger,
  readIssuerId,
  readKeyedMap,
  readLimits,
  readMode,
  readNonce,
  readObject,
  readOptionalInto,
  readPrintable,
  readString,
  readThumbprint,
  readUniqueList,
} from "./claims.ts";
import { encodeBase64url, utf8 } from "./encoding.ts";
import {
  ACTIVATION_REQUEST_TYP,
  BASE64URL_32_BYTES,
  CAPABILITIES_MAX,
  DEACTIVATION_REQUEST_TYP,
  type DocumentMode,
  EMAIL,
  EMAIL_MAX_BYTES,
  HOSTNAME_MAX_BYTES,
  ISSUER_CAPABILITIES,
  ISSUER_NAME_MAX_BYTES,
  ISSUER_REQUEST_MAX_LIFETIME_SECONDS,
  ISSUER_REQUEST_TYP,
  type IssuerCapability,
  isCounter,
  isId,
  LABEL_VALUE_MAX_BYTES,
  PRINTABLE_ASCII,
  REFRESH_REQUEST_TYP,
  REQUEST_LIFETIMES,
  SEEN_HASHES_MAX,
  TRIAL_CLAIM_TYP,
  TRIAL_REQUEST_TYP,
  VERSION_MAX_BYTES,
} from "./grammar.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { parseCompactJws, type SigningKey, signAndReread } from "./jws.ts";
import { type Ed25519Jwk, publicKeyFromJwk, publicKeyToJwk, thumbprint, verifyEd25519 } from "./keys.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { nonceOf, RequestError } from "./request-support.ts";
import { isSourceUrl } from "./src-url.ts";

export type RequestChannel = "network" | "file";

export interface RequestKey {
  jwk: Ed25519Jwk;
  privateKey: SigningKey;
}

interface RequestClaims {
  jwk: Ed25519Jwk;
  aud: string;
  nonce: string;
  iat: number;
}

export interface InstanceReport {
  version?: string;
  labels?: Record<string, string>;
  usage?: Record<string, number>;
}

export interface ActivationRequestClaims extends RequestClaims, InstanceReport {
  mod: DocumentMode;
  lkh?: string;
  alc?: string;
  epoch: number;
  takeover: boolean;
  hostname?: string;
}

export interface RefreshRequestClaims extends RequestClaims, InstanceReport {
  sub: string;
  epoch: number;
  takeover: boolean;
}

export interface DeactivationRequestClaims extends RequestClaims {
  sub: string;
  epoch: number;
}

export interface TrialRequestClaims extends RequestClaims {
  epoch: number;
  returnUrl: string;
  email?: string;
  version?: string;
}

export type TrialClaimClaims = RequestClaims;

export interface IssuerRequestWant {
  cap: IssuerCapability[];
  features: string[];
  limits: Record<string, number>;
  mdl: number;
  mac: number;
}

export interface IssuerRequestClaims extends RequestClaims {
  mod: DocumentMode;
  sub?: string;
  name?: string;
  want: IssuerRequestWant;
}

export interface CreatedRequest {
  token: string;
  nonce: string;
  fingerprint: string;
}

export interface VerifiedRequest<Claims> {
  claims: Claims;
  jkt: string;
  fingerprint: string;
}

interface CreateRequestInput {
  key: RequestKey;
  product: string;
  now?: number;
  nonce?: string;
}

export type LicenseCredential = { licenseKey: string } | { licenseKeyHash: string } | { activationCode: string };

export interface CreateActivationRequestInput extends CreateRequestInput, InstanceReport {
  mode: DocumentMode;
  credential: LicenseCredential;
  epoch: number;
  takeover?: boolean;
  hostname?: string;
}

export interface CreateRefreshRequestInput extends CreateRequestInput, InstanceReport {
  sub: string;
  epoch: number;
  takeover?: boolean;
}

export interface CreateDeactivationRequestInput extends CreateRequestInput {
  sub: string;
  epoch: number;
}

export interface CreateTrialRequestInput extends CreateRequestInput {
  epoch: number;
  returnUrl: string;
  email?: string;
  version?: string;
}

export interface CreateTrialClaimInput extends Omit<CreateRequestInput, "nonce"> {
  nonce: string;
}

export interface CreateIssuerRequestInput extends CreateRequestInput {
  mode: DocumentMode;
  sub?: string;
  name?: string;
  want: IssuerRequestWant;
}

interface VerifyRequestOptions {
  product: string;
  now?: number;
}

interface ReplayOptions {
  seenHashes?: readonly string[];
}

export interface ActivationState {
  epoch: number;
  lastIat: number;
}

export interface VerifyActivationRequestOptions extends VerifyRequestOptions, ReplayOptions {
  mode: DocumentMode;
  channel: RequestChannel;
  activation?: ActivationState;
}

export interface VerifyRefreshRequestOptions extends VerifyRequestOptions, ReplayOptions {
  channel: RequestChannel;
  activation?: ActivationState;
}

export interface VerifyDeactivationRequestOptions extends VerifyRequestOptions, ReplayOptions {
  channel: RequestChannel;
}

export type VerifyTrialClaimOptions = VerifyRequestOptions & ReplayOptions;

export interface VerifyIssuerRequestOptions extends VerifyRequestOptions, ReplayOptions {
  mode: DocumentMode;
}

interface RequestRules extends VerifyRequestOptions, ReplayOptions {
  lifetime: number;
  mode?: DocumentMode;
}

const WHITESPACE = /[ \t\r\n]/g;
const ACTIVATION_CODE_SEPARATORS = /[ \t\r\n-]/g;

async function sha256Base64url(text: string): Promise<string> {
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text))));
}

export function requestFingerprint(token: string): Promise<string> {
  return sha256Base64url(token);
}

export function licenseKeyHash(licenseKey: string): Promise<string> {
  const normalized = licenseKey.replace(WHITESPACE, "");
  return sha256Base64url(normalized === "" ? fail() : normalized);
}

export function activationCodeHash(activationCode: string): Promise<string> {
  const normalized = activationCode
    .replace(ACTIVATION_CODE_SEPARATORS, "")
    .replace(/[a-z]/g, (char) => char.toUpperCase());
  return sha256Base64url(normalized === "" ? fail() : normalized);
}

function readRequestClaims(payload: JsonObject): RequestClaims {
  return {
    jwk: publicKeyToJwk(publicKeyFromJwk(payload.jwk)),
    aud: readId(payload.aud),
    nonce: readNonce(payload.nonce),
    iat: readInteger(payload.iat),
  };
}

function readBoolean(value: JsonValue | undefined): boolean {
  return typeof value === "boolean" ? value : fail();
}

function readVersionInto(claims: { version?: string }, payload: JsonObject): void {
  readOptionalInto(claims, payload, "version", (value) => readPrintable(value, VERSION_MAX_BYTES));
}

const LABEL_RULE: MapValueRule<string> = {
  isValue: (entry): entry is string => typeof entry === "string" && PRINTABLE_ASCII.test(entry),
  maxBytes: LABEL_VALUE_MAX_BYTES,
};

function readReportInto(claims: InstanceReport, payload: JsonObject): void {
  readVersionInto(claims, payload);
  readOptionalInto(claims, payload, "labels", (value) => readKeyedMap(value, FORMAT_LIMITS.labels, LABEL_RULE));
  readOptionalInto(claims, payload, "usage", (value) => readKeyedMap(value, FORMAT_LIMITS.usage, COUNTER_RULE));
}

function readActivationRequest(payload: JsonObject): ActivationRequestClaims {
  const claims: ActivationRequestClaims = {
    ...readRequestClaims(payload),
    mod: readMode(payload.mod),
    epoch: readInteger(payload.epoch),
    takeover: false,
  };
  readOptionalInto(claims, payload, "takeover", readBoolean);
  readOptionalInto(claims, payload, "lkh", readThumbprint);
  readOptionalInto(claims, payload, "alc", readThumbprint);
  if ((claims.lkh === undefined) === (claims.alc === undefined)) {
    fail();
  }
  readOptionalInto(claims, payload, "hostname", (value) => readPrintable(value, HOSTNAME_MAX_BYTES));
  readReportInto(claims, payload);
  return claims;
}

function readRefreshRequest(payload: JsonObject): RefreshRequestClaims {
  const claims: RefreshRequestClaims = {
    ...readRequestClaims(payload),
    sub: readId(payload.sub),
    epoch: readInteger(payload.epoch),
    takeover: false,
  };
  readOptionalInto(claims, payload, "takeover", readBoolean);
  readReportInto(claims, payload);
  return claims;
}

function readDeactivationRequest(payload: JsonObject): DeactivationRequestClaims {
  return { ...readRequestClaims(payload), sub: readId(payload.sub), epoch: readInteger(payload.epoch) };
}

function readTrialRequest(payload: JsonObject): TrialRequestClaims {
  const returnUrl = payload.returnUrl;
  const claims: TrialRequestClaims = {
    ...readRequestClaims(payload),
    epoch: readInteger(payload.epoch),
    returnUrl: typeof returnUrl === "string" && isSourceUrl(returnUrl) ? returnUrl : fail(),
  };
  readOptionalInto(claims, payload, "email", (value) => {
    const email = readString(value, EMAIL_MAX_BYTES);
    return EMAIL.test(email) ? email : fail();
  });
  readVersionInto(claims, payload);
  return claims;
}

function readCapability(value: JsonValue): IssuerCapability {
  return ISSUER_CAPABILITIES.find((capability) => capability === value) ?? fail();
}

function readIssuerRequest(payload: JsonObject): IssuerRequestClaims {
  const want = readObject(payload.want);
  const claims: IssuerRequestClaims = {
    ...readRequestClaims(payload),
    mod: readMode(payload.mod),
    want: {
      cap: readUniqueList(want.cap, CAPABILITIES_MAX, readCapability),
      features: readCeilingFeatures(want.features),
      limits: readLimits(want.limits),
      mdl: readInteger(want.mdl),
      mac: readInteger(want.mac),
    },
  };
  readOptionalInto(claims, payload, "sub", readIssuerId);
  readOptionalInto(claims, payload, "name", (value) => readString(value, ISSUER_NAME_MAX_BYTES));
  return claims;
}

function channelLifetime(channel: RequestChannel): number {
  if (channel === "network") {
    return REQUEST_LIFETIMES.networkSeconds;
  }
  return channel === "file" ? REQUEST_LIFETIMES.fileSeconds : fail("invalid_config");
}

async function createRequest(
  typ: string,
  input: CreateRequestInput,
  claims: Record<string, unknown>,
  read: (payload: JsonObject) => RequestClaims,
): Promise<CreatedRequest> {
  const publicKey = publicKeyFromJwk(input.key.jwk);
  const payload = {
    jwk: publicKeyToJwk(publicKey),
    aud: input.product,
    nonce: nonceOf(input.nonce),
    iat: currentTime(input.now),
    ...claims,
  };
  const document = { typ, kid: await thumbprint(publicKey), payload };
  const { token, claims: signed } = await signAndReread(document, input.key.privateKey, read);
  const { signature, signingInput } = parseCompactJws(token, typ);
  if (!(await verifyEd25519(publicKey, signature, utf8(signingInput)))) {
    fail("bad_signature");
  }
  const { nonce } = signed;
  return { token, nonce, fingerprint: await requestFingerprint(token) };
}

function assertRequestConfig(rules: RequestRules): void {
  const { product, seenHashes } = rules;
  const isHashList =
    seenHashes === undefined ||
    (Array.isArray(seenHashes) &&
      seenHashes.length <= SEEN_HASHES_MAX &&
      seenHashes.every((hash) => typeof hash === "string" && BASE64URL_32_BYTES.test(hash)));
  if (!isId(product) || !isHashList) {
    fail("invalid_config");
  }
}

async function verifyRequest<Claims extends RequestClaims & { mod?: DocumentMode }>(
  token: string,
  typ: string,
  read: (payload: JsonObject) => Claims,
  rules: RequestRules,
): Promise<VerifiedRequest<Claims>> {
  const now = currentTime(rules.now);
  assertRequestConfig(rules);
  const { header, payload, signature, signingInput } = parseCompactJws(token, typ);
  const publicKey = publicKeyFromJwk(payload.jwk);
  const jkt = await thumbprint(publicKey);
  if (header.kid !== jkt) {
    fail();
  }
  if (!(await verifyEd25519(publicKey, signature, utf8(signingInput)))) {
    fail("bad_signature");
  }
  const claims = read(payload);
  if (claims.aud !== rules.product) {
    fail("wrong_audience");
  }
  if (rules.mode !== undefined && claims.mod !== rules.mode) {
    fail("mode_mismatch");
  }
  const isFuture = claims.iat > now + REQUEST_LIFETIMES.futureToleranceSeconds;
  if (isFuture || now >= claims.iat + rules.lifetime) {
    throw new RequestError("expired_request");
  }
  const fingerprint = await requestFingerprint(token);
  if (rules.seenHashes?.includes(fingerprint)) {
    throw new RequestError("replayed_request");
  }
  return { claims, jkt, fingerprint };
}

async function verifyEpochRequest<Claims extends RequestClaims & { epoch: number; takeover: boolean }>(
  token: string,
  typ: string,
  read: (payload: JsonObject) => Claims,
  options: VerifyRefreshRequestOptions & { mode?: DocumentMode },
): Promise<VerifiedRequest<Claims>> {
  const { activation } = options;
  const verified = await verifyRequest(token, typ, read, { ...options, lifetime: channelLifetime(options.channel) });
  if (activation === undefined) {
    return verified;
  }
  if (!isCounter(activation.epoch) || !isCounter(activation.lastIat)) {
    fail("invalid_config");
  }
  const { epoch, takeover, iat } = verified.claims;
  const isNewer = epoch > activation.epoch && iat > activation.lastIat;
  if (takeover ? !isNewer : epoch !== activation.epoch) {
    throw new RequestError("epoch_conflict");
  }
  return verified;
}

async function credentialHash(credential: LicenseCredential): Promise<{ lkh: string } | { alc: string }> {
  if ("licenseKey" in credential) {
    return { lkh: await licenseKeyHash(credential.licenseKey) };
  }
  if ("licenseKeyHash" in credential) {
    return { lkh: credential.licenseKeyHash };
  }
  return { alc: await activationCodeHash(credential.activationCode) };
}

export async function createActivationRequest(input: CreateActivationRequestInput): Promise<CreatedRequest> {
  const hash = await credentialHash(input.credential);
  return createRequest(
    ACTIVATION_REQUEST_TYP,
    input,
    {
      mod: input.mode,
      ...hash,
      epoch: input.epoch,
      takeover: input.takeover || undefined,
      hostname: input.hostname,
      version: input.version,
      labels: input.labels,
      usage: input.usage,
    },
    readActivationRequest,
  );
}

export function verifyActivationRequest(
  token: string,
  options: VerifyActivationRequestOptions,
): Promise<VerifiedRequest<ActivationRequestClaims>> {
  return verifyEpochRequest(token, ACTIVATION_REQUEST_TYP, readActivationRequest, options);
}

export function createRefreshRequest(input: CreateRefreshRequestInput): Promise<CreatedRequest> {
  return createRequest(
    REFRESH_REQUEST_TYP,
    input,
    {
      sub: input.sub,
      epoch: input.epoch,
      takeover: input.takeover || undefined,
      version: input.version,
      labels: input.labels,
      usage: input.usage,
    },
    readRefreshRequest,
  );
}

export function verifyRefreshRequest(
  token: string,
  options: VerifyRefreshRequestOptions,
): Promise<VerifiedRequest<RefreshRequestClaims>> {
  return verifyEpochRequest(token, REFRESH_REQUEST_TYP, readRefreshRequest, options);
}

export function createDeactivationRequest(input: CreateDeactivationRequestInput): Promise<CreatedRequest> {
  return createRequest(
    DEACTIVATION_REQUEST_TYP,
    input,
    { sub: input.sub, epoch: input.epoch },
    readDeactivationRequest,
  );
}

export function verifyDeactivationRequest(
  token: string,
  options: VerifyDeactivationRequestOptions,
): Promise<VerifiedRequest<DeactivationRequestClaims>> {
  const lifetime = channelLifetime(options.channel);
  return verifyRequest(token, DEACTIVATION_REQUEST_TYP, readDeactivationRequest, { ...options, lifetime });
}

export function createTrialRequest(input: CreateTrialRequestInput): Promise<CreatedRequest> {
  return createRequest(
    TRIAL_REQUEST_TYP,
    input,
    { epoch: input.epoch, returnUrl: input.returnUrl, email: input.email, version: input.version },
    readTrialRequest,
  );
}

export function verifyTrialRequest(
  token: string,
  options: VerifyRequestOptions,
): Promise<VerifiedRequest<TrialRequestClaims>> {
  return verifyRequest(token, TRIAL_REQUEST_TYP, readTrialRequest, {
    product: options.product,
    now: options.now,
    lifetime: REQUEST_LIFETIMES.trialRequestSeconds,
  });
}

export function createTrialClaim(input: CreateTrialClaimInput): Promise<CreatedRequest> {
  return createRequest(TRIAL_CLAIM_TYP, input, {}, readRequestClaims);
}

export function verifyTrialClaim(
  token: string,
  options: VerifyTrialClaimOptions,
): Promise<VerifiedRequest<TrialClaimClaims>> {
  return verifyRequest(token, TRIAL_CLAIM_TYP, readRequestClaims, {
    ...options,
    lifetime: REQUEST_LIFETIMES.networkSeconds,
  });
}

export function createIssuerRequest(input: CreateIssuerRequestInput): Promise<CreatedRequest> {
  return createRequest(
    ISSUER_REQUEST_TYP,
    input,
    { mod: input.mode, sub: input.sub, name: input.name, want: input.want },
    readIssuerRequest,
  );
}

export function verifyIssuerRequest(
  token: string,
  options: VerifyIssuerRequestOptions,
): Promise<VerifiedRequest<IssuerRequestClaims>> {
  return verifyRequest(token, ISSUER_REQUEST_TYP, readIssuerRequest, {
    ...options,
    lifetime: ISSUER_REQUEST_MAX_LIFETIME_SECONDS,
  });
}
