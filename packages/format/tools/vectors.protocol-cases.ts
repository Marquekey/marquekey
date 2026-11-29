import { encodeBase64url, utf8 } from "../src/encoding.ts";
import {
  type CompositeJwk,
  createActivationRequest,
  createDeactivationRequest,
  createIssuerRequest,
  createRefreshRequest,
  createTrialClaim,
  createTrialRequest,
  licenseKeyHash,
  publicKeyToJwk,
  requestFingerprint,
  type SigningKey,
  signInstanceRequest,
  thumbprint,
} from "../src/sign.ts";
import { alterSignature, DAY, headerOf, NOW, nonceFor, signJwsText, type VectorContext } from "./vectors.context.ts";
import { ENCODINGS, holdsWithoutCofactor, universalSignature } from "./vectors.ed25519.ts";
import {
  type CanonInput,
  LICENSE_SUB,
  OTHER_PRODUCT,
  PRODUCT,
  type RequestInput,
  type RequestTyp,
  replaceOnce,
  type Vector,
} from "./vectors.model.ts";
import { concatBytes, prefixedMessage, signPrefixed } from "./vectors.signer.ts";

const MINUTE = 60;

async function requestVectors(context: VectorContext): Promise<Vector[]> {
  const { keys } = context;
  const key = { jwk: publicKeyToJwk(keys.instance.publicKey), privateKey: keys.instance.privateKey };
  const otherKey = keys["instance-other"];
  const credential = { licenseKey: "mk_lic_vectors_0123456789abcdefghijklmnopqrstuv" };
  const base = { key, product: PRODUCT, now: NOW };
  const request = (
    id: string,
    description: string,
    typ: RequestTyp,
    token: string,
    expected: Vector["expected"],
    overrides: Partial<RequestInput> = {},
  ): Vector =>
    ({
      id,
      kind: "request",
      description,
      input: { token, typ, channel: "network", product: PRODUCT, mod: "live", now: NOW + MINUTE, ...overrides },
      expected,
    }) as Vector;
  const ok = { result: "ok" as const };
  const fail = (code: string) => ({ result: "error" as const, code });
  const activation = await createActivationRequest({
    ...base,
    mode: "live",
    credential,
    epoch: 1,
    nonce: await nonceFor("activation"),
  });
  const activationPayload = async (overrides: Record<string, unknown>) =>
    JSON.stringify({
      jwk: key.jwk,
      aud: PRODUCT,
      nonce: await nonceFor("activation-raw"),
      iat: NOW,
      mod: "live",
      lkh: await licenseKeyHash(credential.licenseKey),
      epoch: 1,
      ...overrides,
    });
  const rawActivation = async (
    overrides: Record<string, unknown>,
    signer: SigningKey = key.privateKey,
    kid = keys.instance.kid,
  ) => signJwsText(headerOf("activation-request+jwt", kid), await activationPayload(overrides), signer);
  const labelsInOrder = async (labels: Record<string, string>, from: string, to: string) =>
    signJwsText(
      headerOf("activation-request+jwt", keys.instance.kid),
      replaceOnce(await activationPayload({ labels }), `"${from}"`, `"${to}"`),
      key.privateKey,
    );
  const refresh = (nonce: string, overrides: { epoch: number; takeover?: boolean; now?: number }) =>
    createRefreshRequest({ ...base, sub: LICENSE_SUB, nonce, ...overrides });
  const takeover = await refresh(await nonceFor("refresh-takeover"), { epoch: 3, takeover: true });
  const trialRequest = await createTrialRequest({
    ...base,
    epoch: 0,
    returnUrl: "https://app.example.com/trial",
    nonce: await nonceFor("trial-request"),
  });
  const smallOrderKey = concatBytes(keys.instance.signer.mldsaPublicKey, ENCODINGS.identity);
  const smallOrderJwk: CompositeJwk = publicKeyToJwk(smallOrderKey);
  const smallOrderHeader = headerOf("activation-request+jwt", await thumbprint(smallOrderKey));
  const smallOrderSigningInput = `${encodeBase64url(utf8(smallOrderHeader))}.${encodeBase64url(utf8(await activationPayload({ jwk: smallOrderJwk })))}`;
  const smallOrderMessage = prefixedMessage("jws:v1", utf8(smallOrderSigningInput));
  const smallOrderSignature = concatBytes(
    signPrefixed(keys.instance.signer, smallOrderMessage).mldsa,
    universalSignature(),
  );
  const smallOrderToken = `${smallOrderSigningInput}.${encodeBase64url(smallOrderSignature)}`;
  if (!(await holdsWithoutCofactor(ENCODINGS.identity, universalSignature(), smallOrderMessage))) {
    throw new Error("vectors: requests/activation-small-order-key cofactorless equation");
  }
  const rawTrial = async (overrides: Record<string, unknown>) =>
    signJwsText(
      headerOf("trial-request+jwt", keys.instance.kid),
      JSON.stringify({
        jwk: key.jwk,
        aud: PRODUCT,
        epoch: 0,
        nonce: await nonceFor("trial-raw"),
        iat: NOW,
        returnUrl: "https://app.example.com/trial",
        ...overrides,
      }),
      key.privateKey,
    );
  const rawIssuerRequest = async (want: Record<string, unknown>) =>
    signJwsText(
      headerOf("issuer-request+jwt", keys.instance.kid),
      JSON.stringify({ jwk: key.jwk, aud: PRODUCT, mod: "live", iat: NOW, nonce: await nonceFor("issuer-raw"), want }),
      key.privateKey,
    );
  const counters = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`counter${index}`, index]));
  const labels = (count: number, value: string) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`label${index}`, value]));
  const issuerWant = {
    cap: ["license.issue" as const],
    features: ["*"],
    limits: {},
    mdl: 400 * DAY,
    mac: 1_000_000_000,
  };

  return [
    request(
      "requests/activation-valid",
      "Activation request with lkh over the network",
      "activation-request+jwt",
      activation.token,
      ok,
    ),
    request(
      "requests/activation-code-valid",
      "Activation request with alc as a file",
      "activation-request+jwt",
      (
        await createActivationRequest({
          ...base,
          mode: "live",
          credential: { activationCode: "abcd-efgh-2345" },
          epoch: 0,
          nonce: await nonceFor("activation-code"),
        })
      ).token,
      ok,
      { channel: "file", now: NOW + 6 * DAY },
    ),
    request(
      "requests/refresh-valid",
      "Refresh request as a file",
      "refresh-request+jwt",
      (await refresh(await nonceFor("refresh"), { epoch: 2 })).token,
      ok,
      {
        channel: "file",
        now: NOW + 6 * DAY,
        activation: { epoch: 2, lastIat: NOW - DAY },
      },
    ),
    request(
      "requests/deactivation-valid",
      "Deactivation request as a file",
      "deactivation-request+jwt",
      (await createDeactivationRequest({ ...base, sub: LICENSE_SUB, epoch: 2, nonce: await nonceFor("deactivation") }))
        .token,
      ok,
      { channel: "file", now: NOW + 6 * DAY },
    ),
    request(
      "requests/trial-request-valid",
      "Trial request 59 minutes old",
      "trial-request+jwt",
      trialRequest.token,
      ok,
      {
        now: NOW + 59 * MINUTE,
      },
    ),
    request(
      "requests/trial-request-repeated",
      "A repeated trial request is not a replay: it is idempotent by nonce",
      "trial-request+jwt",
      trialRequest.token,
      ok,
      { seenHashes: [trialRequest.fingerprint] },
    ),
    request(
      "requests/trial-request-over-one-hour",
      "Trial request older than one hour",
      "trial-request+jwt",
      trialRequest.token,
      fail("expired_request"),
      {
        now: NOW + 3601,
      },
    ),
    request(
      "requests/trial-claim-valid",
      "Trial claim over the network",
      "trial-claim+jwt",
      (await createTrialClaim({ ...base, nonce: trialRequest.nonce })).token,
      ok,
    ),
    request(
      "requests/issuer-request-valid",
      "Issuer certificate request six days old",
      "issuer-request+jwt",
      (await createIssuerRequest({ ...base, mode: "live", want: issuerWant, nonce: await nonceFor("issuer-request") }))
        .token,
      ok,
      { now: NOW + 6 * DAY },
    ),
    request(
      "requests/issuer-request-over-seven-days",
      "Issuer certificate request older than seven days",
      "issuer-request+jwt",
      (await createIssuerRequest({ ...base, mode: "live", want: issuerWant, nonce: await nonceFor("issuer-request") }))
        .token,
      fail("expired_request"),
      { now: NOW + 7 * DAY + 1 },
    ),
    request(
      "requests/activation-expired-file",
      "Activation file request older than seven days",
      "activation-request+jwt",
      activation.token,
      fail("expired_request"),
      {
        channel: "file",
        now: NOW + 7 * DAY + 1,
      },
    ),
    request(
      "requests/activation-online-over-ten-minutes",
      "Activation request over the network older than ten minutes",
      "activation-request+jwt",
      activation.token,
      fail("expired_request"),
      { now: NOW + 10 * MINUTE + 1 },
    ),
    request(
      "requests/activation-from-future",
      "Activation request with iat 301 seconds ahead of now",
      "activation-request+jwt",
      activation.token,
      fail("expired_request"),
      {
        now: NOW - 301,
      },
    ),
    request(
      "requests/activation-replayed",
      "Activation request whose hash was already seen",
      "activation-request+jwt",
      activation.token,
      fail("replayed_request"),
      {
        seenHashes: [await requestFingerprint(activation.token)],
      },
    ),
    request(
      "requests/config-unknown-typ",
      "Verifier configured with a request type it does not support",
      "activation-request+jwt",
      activation.token,
      fail("invalid_config"),
      { typ: "license+jwt" as RequestTyp },
    ),
    request(
      "requests/config-product-not-id",
      "Verifier configured with a product that is not an Id",
      "activation-request+jwt",
      activation.token,
      fail("invalid_config"),
      { product: "not an id" },
    ),
    request(
      "requests/config-seen-hashes-invalid",
      "seenHashes that is not a list of fingerprints",
      "activation-request+jwt",
      activation.token,
      fail("invalid_config"),
      { seenHashes: ["not-a-fingerprint"] },
    ),
    request(
      "requests/activation-wrong-audience",
      "Activation request for another product",
      "activation-request+jwt",
      activation.token,
      fail("wrong_audience"),
      {
        product: OTHER_PRODUCT,
      },
    ),
    request(
      "requests/activation-mode-mismatch",
      "Live activation request checked by a test verifier",
      "activation-request+jwt",
      activation.token,
      fail("mode_mismatch"),
      {
        mod: "test",
      },
    ),
    request(
      "requests/activation-other-key",
      "Activation request whose jwk is the instance key but signed by another key",
      "activation-request+jwt",
      await rawActivation({}, otherKey.privateKey),
      fail("bad_signature"),
    ),
    request(
      "requests/activation-kid-not-thumbprint",
      "Activation request whose kid is not the thumbprint of its jwk",
      "activation-request+jwt",
      await rawActivation({}, key.privateKey, otherKey.kid),
      fail("malformed"),
    ),
    request(
      "requests/activation-lkh-and-alc",
      "Activation request with lkh and alc",
      "activation-request+jwt",
      await rawActivation({ alc: await licenseKeyHash("ABCDEFGH2345") }),
      fail("malformed"),
    ),
    request(
      "requests/activation-no-credential",
      "Activation request without lkh nor alc",
      "activation-request+jwt",
      await rawActivation({ lkh: undefined }),
      fail("malformed"),
    ),
    request(
      "requests/activation-takeover-not-boolean",
      "Activation request with takeover as a string",
      "activation-request+jwt",
      await rawActivation({ takeover: "true" }),
      fail("malformed"),
    ),
    request(
      "requests/activation-labels-nine",
      "Activation request with 9 labels",
      "activation-request+jwt",
      await rawActivation({ labels: labels(9, "x") }),
      fail("too_large"),
    ),
    request(
      "requests/activation-label-value-65",
      "Activation request with a label value of 65 characters",
      "activation-request+jwt",
      await rawActivation({ labels: labels(1, "v".repeat(65)) }),
      fail("too_large"),
    ),
    request(
      "requests/activation-labels-long-value-then-bad-key",
      "Activation request whose labels have a value of 65 characters and then the key 0: malformed, whatever the member order",
      "activation-request+jwt",
      await labelsInOrder({ region: "v".repeat(65), zone: "x" }, "zone", "0"),
      fail("malformed"),
    ),
    request(
      "requests/activation-labels-bad-key-then-long-value",
      "Activation request whose labels have the key 0 and then a value of 65 characters: malformed, whatever the member order",
      "activation-request+jwt",
      await labelsInOrder({ zone: "x", region: "v".repeat(65) }, "zone", "0"),
      fail("malformed"),
    ),
    request(
      "requests/activation-labels-long-value-then-unprintable",
      "Activation request whose labels have a value of 65 characters and then a non-printable value: malformed",
      "activation-request+jwt",
      await rawActivation({ labels: { region: "v".repeat(65), zone: "a\u0001" } }),
      fail("malformed"),
    ),
    request(
      "requests/activation-jwk-with-priv",
      "Activation request whose jwk carries a private priv",
      "activation-request+jwt",
      await rawActivation({ jwk: { ...key.jwk, priv: encodeBase64url(keys.instance.seed) } }),
      fail("malformed"),
    ),
    {
      id: "requests/activation-small-order-key",
      kind: "request",
      description:
        "Activation request whose instance key has the identity point as Ed25519 half and the universal Ed25519 signature",
      fabricated: true,
      recipe:
        "jwk pub = the real ML-DSA-65 half of the instance key || 0100..00 (identity), kid = its RFC 7638 thumbprint, ML-DSA-65 part valid, Ed25519 part R = identity and S = 0",
      input: {
        token: smallOrderToken,
        typ: "activation-request+jwt",
        channel: "network",
        product: PRODUCT,
        mod: "live",
        now: NOW + MINUTE,
      },
      expected: fail("bad_signature"),
    },
    request(
      "requests/refresh-epoch-conflict",
      "Refresh without takeover whose epoch differs from the stored one",
      "refresh-request+jwt",
      (await refresh(await nonceFor("refresh-conflict"), { epoch: 2 })).token,
      fail("epoch_conflict"),
      { activation: { epoch: 3, lastIat: NOW - DAY } },
    ),
    request(
      "requests/activation-epoch-conflict",
      "Activation without takeover whose epoch differs from the stored one",
      "activation-request+jwt",
      activation.token,
      fail("epoch_conflict"),
      { activation: { epoch: 0, lastIat: NOW - DAY } },
    ),
    request(
      "requests/trial-request-return-url-loopback",
      "Trial request with an http returnUrl on 127.0.0.1",
      "trial-request+jwt",
      await rawTrial({ returnUrl: "http://127.0.0.1:8080/trial" }),
      ok,
    ),
    request(
      "requests/trial-request-return-url-http-remote",
      "Trial request with an http returnUrl on a remote host",
      "trial-request+jwt",
      await rawTrial({ returnUrl: "http://app.example.com/trial" }),
      fail("malformed"),
    ),
    request(
      "requests/trial-request-return-url-query",
      "Trial request with a returnUrl that carries a query",
      "trial-request+jwt",
      await rawTrial({ returnUrl: "https://app.example.com/trial?next=1" }),
      fail("malformed"),
    ),
    request(
      "requests/trial-request-email-invalid",
      "Trial request with an email without @",
      "trial-request+jwt",
      await rawTrial({ email: "person.example.com" }),
      fail("malformed"),
    ),
    request(
      "requests/activation-hostname-254",
      "Activation request with a hostname of 254 bytes",
      "activation-request+jwt",
      await rawActivation({ hostname: "h".repeat(254) }),
      fail("too_large"),
    ),
    request(
      "requests/activation-hostname-unprintable",
      "Activation request with a hostname that is not printable ASCII",
      "activation-request+jwt",
      await rawActivation({ hostname: "build\u000101" }),
      fail("malformed"),
    ),
    request(
      "requests/activation-usage-33",
      "Activation request with 33 usage counters",
      "activation-request+jwt",
      await rawActivation({ usage: counters(33) }),
      fail("too_large"),
    ),
    request(
      "requests/activation-usage-negative",
      "Activation request with a negative usage counter",
      "activation-request+jwt",
      await rawActivation({ usage: { seats: -1 } }),
      fail("malformed"),
    ),
    request(
      "requests/issuer-request-want-cap-unknown",
      "Issuer request whose want.cap holds a capability outside the closed list",
      "issuer-request+jwt",
      await rawIssuerRequest({ ...issuerWant, cap: ["license.issue", "license.extend"] }),
      fail("malformed"),
    ),
    request(
      "requests/refresh-takeover-valid",
      "Takeover with a greater epoch and a newer iat",
      "refresh-request+jwt",
      takeover.token,
      ok,
      {
        activation: { epoch: 2, lastIat: NOW - DAY },
      },
    ),
    request(
      "requests/refresh-takeover-epoch-equal",
      "Takeover with the stored epoch",
      "refresh-request+jwt",
      takeover.token,
      fail("epoch_conflict"),
      {
        activation: { epoch: 3, lastIat: NOW - DAY },
      },
    ),
    request(
      "requests/refresh-takeover-epoch-lower",
      "Takeover with an epoch lower than the stored one",
      "refresh-request+jwt",
      takeover.token,
      fail("epoch_conflict"),
      {
        activation: { epoch: 4, lastIat: NOW - DAY },
      },
    ),
    request(
      "requests/refresh-takeover-iat-not-newer",
      "Takeover whose iat equals the last accepted one",
      "refresh-request+jwt",
      takeover.token,
      fail("epoch_conflict"),
      {
        activation: { epoch: 2, lastIat: NOW },
      },
    ),
  ];
}

async function canonVectors(context: VectorContext): Promise<Vector[]> {
  const { keys } = context;
  const jwk = publicKeyToJwk(keys.instance.publicKey);
  const sign = async (method: string, target: string, body: string): Promise<CanonInput> => {
    const nonce = await nonceFor(`canon-${method}`);
    const headers = await signInstanceRequest({
      method,
      url: `https://licenses.example.com${target}`,
      body,
      license: LICENSE_SUB,
      epoch: 3,
      jwk,
      privateKey: keys.instance.privateKey,
      now: NOW,
      nonce,
    });
    return {
      method,
      target,
      license: LICENSE_SUB,
      jkt: keys.instance.kid,
      epoch: 3,
      timestamp: NOW,
      nonce,
      body,
      signature: headers["Marquekey-Instance-Signature"],
      jwk,
    };
  };
  const signed = await sign("POST", "/v1/instance/heartbeat", '{"usage":{"seats":4}}');
  const empty = await sign("GET", "/v1/instance/status?full=1", "");
  const canon = (id: string, description: string, input: CanonInput, expected: Vector["expected"]): Vector =>
    ({ id, kind: "canon", description, input, expected }) as Vector;
  const altered = (field: string, description: string, overrides: Partial<CanonInput>) =>
    canon(
      `requests/canon-altered-${field}`,
      description,
      { ...signed, ...overrides },
      { result: "error", code: "bad_signature" },
    );
  const flipped = alterSignature(`a.b.${signed.signature}`).split(".")[2] ?? "";
  const ed25519Only = encodeBase64url(
    signPrefixed(keys.instance.signer, prefixedMessage("instance-request:v1", utf8("MK-SIG1"))).ed25519,
  );

  return [
    canon("requests/canon-valid", "MK-SIG1 signature of a POST with a body", signed, { result: "ok" }),
    canon("requests/canon-valid-empty-body", "MK-SIG1 signature of a GET with a query and an empty body", empty, {
      result: "ok",
    }),
    altered("method", "Method changed to PUT", { method: "PUT" }),
    altered("target", "Target changed", { target: "/v1/instance/heartbeats" }),
    altered("license", "License changed", { license: "lic_01JB7R1N8D" }),
    altered("jkt", "jkt of another instance", { jkt: keys["instance-other"].kid }),
    altered("epoch", "Epoch changed from 3 to 4", { epoch: 4 }),
    altered("timestamp", "Timestamp one second later", { timestamp: NOW + 1 }),
    altered("nonce", "Another nonce", { nonce: await nonceFor("canon-other") }),
    altered("body", "Body with another value", { body: '{"usage":{"seats":5}}' }),
    altered("signature", "First byte of the signature flipped", { signature: flipped }),
    canon(
      "requests/canon-unsigned-route",
      "Target of a route that is never signed",
      { ...signed, target: "/v1/instance/activate" },
      {
        result: "error",
        code: "malformed",
      },
    ),
    canon(
      "requests/canon-unsigned-route-trial-requests",
      "Target of the trial requests route, which is never signed",
      { ...signed, target: "/v1/instance/trial/requests" },
      { result: "error", code: "malformed" },
    ),
    canon(
      "requests/canon-signature-4497-characters",
      "Signature header one character short",
      { ...signed, signature: signed.signature.slice(0, -1) },
      { result: "error", code: "malformed" },
    ),
    canon(
      "requests/canon-signature-ed25519-only",
      "Signature header with an Ed25519 signature alone",
      { ...signed, signature: ed25519Only },
      { result: "error", code: "malformed" },
    ),
  ];
}

export async function protocolVectors(context: VectorContext): Promise<Vector[]> {
  return [...(await requestVectors(context)), ...(await canonVectors(context))];
}
