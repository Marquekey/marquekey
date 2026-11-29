import { describe, expect, test } from "bun:test";
import { z } from "zod";
import type { SigningKey } from "./composite.ts";
import { issuerRequestSchema } from "./documents/issuer-request.ts";
import {
  activationRequestSchema,
  deactivationRequestSchema,
  refreshRequestSchema,
  trialClaimSchema,
  trialRequestSchema,
} from "./documents/requests.ts";
import { encodeBase64url, utf8 } from "./encoding.ts";
import {
  ACTIVATION_REQUEST_TYP,
  EMAIL,
  ISSUER_REQUEST_TYP,
  REFRESH_REQUEST_TYP,
  TRIAL_CLAIM_TYP,
  TRIAL_REQUEST_TYP,
} from "./grammar.ts";
import { parseCompactJws } from "./jws.ts";
import { publicKeyToJwk, thumbprint } from "./keys.ts";
import { REQUEST_ERRORS, RequestError } from "./request-support.ts";
import {
  activationCodeHash,
  type CreateActivationRequestInput,
  createActivationRequest,
  createDeactivationRequest,
  createIssuerRequest,
  createRefreshRequest,
  createTrialClaim,
  createTrialRequest,
  licenseKeyHash,
  requestFingerprint,
  verifyActivationRequest,
  verifyDeactivationRequest,
  verifyIssuerRequest,
  verifyRefreshRequest,
  verifyTrialClaim,
  verifyTrialRequest,
} from "./requests.ts";
import { ISSUER_SUB, NOW, PRODUCT, signRawJws } from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";
import { VERIFIER_ERRORS } from "./verifier-errors.ts";

const LICENSE_KEY = "mk_live_7hQ2c9Xv4mJ8pR1sT6wY3zA5bD0eF2gH";
const ACTIVATION = "act_01JB7R3N5Y6Z7A8B9C0D1E2F3G";
const NONCE = "AAECAwQFBgcICQoLDA0ODw";
const NETWORK_LIFETIME = 600;
const FILE_LIFETIME = 604_800;
const NETWORK = { product: PRODUCT, channel: "network", now: NOW } as const;
const FILE = { product: PRODUCT, channel: "file", now: NOW } as const;

async function identity() {
  const pair = await generateKey();
  const jwk = publicKeyToJwk(pair.publicKey);
  return { ...pair, jwk, jkt: await thumbprint(pair.publicKey), key: { jwk, privateKey: pair.privateKey } };
}

type Identity = Awaited<ReturnType<typeof identity>>;

function activationInput(id: Identity, overrides: Partial<CreateActivationRequestInput> = {}) {
  return {
    key: id.key,
    product: PRODUCT,
    mode: "live",
    credential: { licenseKey: LICENSE_KEY },
    epoch: 2,
    now: NOW,
    ...overrides,
  } satisfies CreateActivationRequestInput;
}

async function errorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    return error instanceof RequestError ? error.code : codeOf(() => Promise.reject(error));
  }
}

async function craft(
  id: Identity,
  typ: string,
  payload: Record<string, unknown>,
  options: { kid?: string; signer?: SigningKey } = {},
): Promise<string> {
  const header = JSON.stringify({ alg: "mldsa65-ed25519", typ, kid: options.kid ?? id.jkt });
  return signRawJws(header, JSON.stringify({ jwk: id.jwk, ...payload }), options.signer ?? id.privateKey);
}

function activationPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    aud: PRODUCT,
    mod: "live",
    lkh: "n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sbbDwiQ0",
    epoch: 0,
    nonce: NONCE,
    iat: NOW,
    ...overrides,
  };
}

async function sha256(text: string): Promise<string> {
  return encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text))));
}

describe("instance requests round trip (F 4.9)", () => {
  test("an activation request verifies with its claims, its jkt and the fingerprint of the JWS, and passes its schema", async () => {
    const id = await identity();
    const created = await createActivationRequest(
      activationInput(id, {
        takeover: true,
        hostname: "srv-01.acme.internal",
        version: "2.4.0",
        labels: { edition: "enterprise" },
        usage: { seats: 12 },
      }),
    );
    const verified = await verifyActivationRequest(created.token, { ...FILE, mode: "live" });
    expect(verified.claims).toEqual({
      jwk: id.jwk,
      aud: PRODUCT,
      mod: "live",
      lkh: await sha256(LICENSE_KEY),
      epoch: 2,
      nonce: created.nonce,
      iat: NOW,
      takeover: true,
      hostname: "srv-01.acme.internal",
      version: "2.4.0",
      labels: { edition: "enterprise" },
      usage: { seats: 12 },
    });
    expect(verified.jkt).toBe(id.jkt);
    expect(verified.fingerprint).toBe(await sha256(created.token));
    expect(created.fingerprint).toBe(verified.fingerprint);
    expect(await requestFingerprint(created.token)).toBe(verified.fingerprint);
    const { header, payload } = parseCompactJws(created.token, ACTIVATION_REQUEST_TYP);
    expect(header.kid).toBe(id.jkt);
    expect(payload.takeover).toBe(true);
    expect(activationRequestSchema.safeParse(payload).success).toBe(true);
  });

  test("refresh, deactivation, trial request, trial claim and issuer request verify and pass their schemas", async () => {
    const id = await identity();
    const refresh = await createRefreshRequest({
      key: id.key,
      product: PRODUCT,
      sub: ACTIVATION,
      epoch: 1,
      now: NOW,
      usage: { seats: 3 },
    });
    expect((await verifyRefreshRequest(refresh.token, FILE)).claims).toEqual({
      jwk: id.jwk,
      aud: PRODUCT,
      sub: ACTIVATION,
      epoch: 1,
      nonce: refresh.nonce,
      iat: NOW,
      takeover: false,
      usage: { seats: 3 },
    });
    const deactivation = await createDeactivationRequest({
      key: id.key,
      product: PRODUCT,
      sub: ACTIVATION,
      epoch: 1,
      now: NOW,
    });
    expect((await verifyDeactivationRequest(deactivation.token, FILE)).claims.sub).toBe(ACTIVATION);
    const trial = await createTrialRequest({
      key: id.key,
      product: PRODUCT,
      epoch: 0,
      now: NOW,
      returnUrl: "http://localhost:8080/license",
      email: "ops@acme.example",
    });
    expect((await verifyTrialRequest(trial.token, { product: PRODUCT, now: NOW })).claims.returnUrl).toBe(
      "http://localhost:8080/license",
    );
    const claim = await createTrialClaim({ key: id.key, product: PRODUCT, nonce: trial.nonce, now: NOW });
    expect((await verifyTrialClaim(claim.token, { product: PRODUCT, now: NOW })).claims.nonce).toBe(trial.nonce);
    const want = { cap: ["license.issue" as const], features: ["*"], limits: {}, mdl: 7_776_000, mac: 1_000_000_000 };
    const issuer = await createIssuerRequest({
      key: id.key,
      product: PRODUCT,
      mode: "test",
      sub: ISSUER_SUB,
      now: NOW,
      want,
    });
    const verifiedIssuer = await verifyIssuerRequest(issuer.token, { product: PRODUCT, mode: "test", now: NOW });
    expect(verifiedIssuer.claims.want).toEqual(want);
    expect(verifiedIssuer.claims.sub).toBe(ISSUER_SUB);
    const schemas: [string, string, z.ZodType][] = [
      [refresh.token, REFRESH_REQUEST_TYP, refreshRequestSchema],
      [deactivation.token, "deactivation-request+jwt", deactivationRequestSchema],
      [trial.token, TRIAL_REQUEST_TYP, trialRequestSchema],
      [claim.token, TRIAL_CLAIM_TYP, trialClaimSchema],
      [issuer.token, ISSUER_REQUEST_TYP, issuerRequestSchema],
    ];
    for (const [token, typ, schema] of schemas) {
      expect(schema.safeParse(parseCompactJws(token, typ).payload).success).toBe(true);
    }
  });

  test("with a fixed clock and nonce the same key gives the same signing input; the hedged signatures differ and both verify", async () => {
    const id = await identity();
    const first = await createActivationRequest(activationInput(id, { nonce: NONCE }));
    const second = await createActivationRequest(activationInput(id, { nonce: NONCE }));
    const signingInput = (token: string) => token.slice(0, token.lastIndexOf("."));
    expect(signingInput(first.token)).toBe(signingInput(second.token));
    expect(first.token).not.toBe(second.token);
    for (const created of [first, second]) {
      expect(await errorOf(() => verifyActivationRequest(created.token, { ...NETWORK, mode: "live" }))).toBe("ok");
    }
    expect(first.nonce).toBe(NONCE);
    const random = await createActivationRequest(activationInput(id));
    expect(random.nonce).not.toBe(NONCE);
  });

  test("unknown claims are tolerated and left out of the verified claims", async () => {
    const id = await identity();
    const token = await craft(id, ACTIVATION_REQUEST_TYP, activationPayload({ future: { a: 1 } }));
    const verified = await verifyActivationRequest(token, { ...NETWORK, mode: "live" });
    expect(Object.hasOwn(verified.claims, "future")).toBe(false);
    expect(verified.claims.takeover).toBe(false);
  });

  test("the request errors are not verifier document errors", () => {
    expect(REQUEST_ERRORS.filter((code) => (VERIFIER_ERRORS as readonly string[]).includes(code))).toEqual([]);
  });
});

describe("request lifetime (F 4.9)", () => {
  test("a network request lives 10 minutes and a file request 7 days, with 5 minutes toward the future", async () => {
    const id = await identity();
    const { token } = await createActivationRequest(activationInput(id));
    const at = (now: number, channel: "network" | "file") =>
      errorOf(() => verifyActivationRequest(token, { product: PRODUCT, mode: "live", channel, now }));
    expect(await at(NOW + NETWORK_LIFETIME - 1, "network")).toBe("ok");
    expect(await at(NOW + NETWORK_LIFETIME, "network")).toBe("expired_request");
    expect(await at(NOW + NETWORK_LIFETIME, "file")).toBe("ok");
    expect(await at(NOW + FILE_LIFETIME - 1, "file")).toBe("ok");
    expect(await at(NOW + FILE_LIFETIME, "file")).toBe("expired_request");
    expect(await at(NOW - 300, "network")).toBe("ok");
    expect(await at(NOW - 301, "network")).toBe("expired_request");
  });

  test("trial request lives 1 hour, trial claim 10 minutes and issuer request 7 days whatever the channel", async () => {
    const id = await identity();
    const trial = await createTrialRequest({
      key: id.key,
      product: PRODUCT,
      epoch: 0,
      now: NOW,
      returnUrl: "https://shop.acme.example",
    });
    expect(await errorOf(() => verifyTrialRequest(trial.token, { product: PRODUCT, now: NOW + 3_599 }))).toBe("ok");
    expect(await errorOf(() => verifyTrialRequest(trial.token, { product: PRODUCT, now: NOW + 3_600 }))).toBe(
      "expired_request",
    );
    const claim = await createTrialClaim({ key: id.key, product: PRODUCT, nonce: trial.nonce, now: NOW });
    expect(await errorOf(() => verifyTrialClaim(claim.token, { product: PRODUCT, now: NOW + 600 }))).toBe(
      "expired_request",
    );
    const want = { cap: ["brand.sign" as const], features: ["sso"], limits: { seats: 10 }, mdl: 1, mac: 1 };
    const issuer = await createIssuerRequest({ key: id.key, product: PRODUCT, mode: "live", now: NOW, want });
    const issuerAt = (now: number) =>
      errorOf(() => verifyIssuerRequest(issuer.token, { product: PRODUCT, mode: "live", now }));
    expect(await issuerAt(NOW + FILE_LIFETIME - 1)).toBe("ok");
    expect(await issuerAt(NOW + FILE_LIFETIME)).toBe("expired_request");
  });

  test("an unknown channel, an invalid clock or a broken activation state is invalid_config", async () => {
    const id = await identity();
    const { token } = await createActivationRequest(activationInput(id));
    const options = { product: PRODUCT, mode: "live" as const, now: NOW };
    expect(await errorOf(() => verifyActivationRequest(token, { ...options, channel: "qr" as "file" }))).toBe(
      "invalid_config",
    );
    expect(await errorOf(() => verifyActivationRequest(token, { ...options, channel: "file", now: -1 }))).toBe(
      "invalid_config",
    );
    const activation = { epoch: 1.5, lastIat: 0 };
    expect(await errorOf(() => verifyActivationRequest(token, { ...options, channel: "file", activation }))).toBe(
      "invalid_config",
    );
  });
});

describe("proof of possession (F 4.1 and 4.9)", () => {
  test("a kid that is not the thumbprint of the jwk is malformed", async () => {
    const id = await identity();
    const other = await identity();
    const token = await craft(id, ACTIVATION_REQUEST_TYP, activationPayload(), { kid: other.jkt });
    expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("malformed");
  });

  test("a request signed by another key than its jwk is bad_signature", async () => {
    const id = await identity();
    const other = await identity();
    const token = await craft(id, ACTIVATION_REQUEST_TYP, activationPayload(), { signer: other.privateKey });
    expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("bad_signature");
    const issuer = await craft(id, ISSUER_REQUEST_TYP, {}, { signer: other.privateKey });
    expect(await errorOf(() => verifyIssuerRequest(issuer, { product: PRODUCT, mode: "live", now: NOW }))).toBe(
      "bad_signature",
    );
  });

  test("an instance key of small order is bad_signature and a jwk with d is malformed", async () => {
    const id = await identity();
    const identityPoint = new Uint8Array(id.publicKey);
    identityPoint.fill(0, identityPoint.length - 32);
    identityPoint[identityPoint.length - 32] = 1;
    const jwk = publicKeyToJwk(identityPoint);
    const header = JSON.stringify({
      alg: "mldsa65-ed25519",
      typ: ACTIVATION_REQUEST_TYP,
      kid: await thumbprint(identityPoint),
    });
    const token = await signRawJws(header, JSON.stringify({ ...activationPayload(), jwk }), id.privateKey);
    expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("bad_signature");
    const withD = await signRawJws(
      JSON.stringify({ alg: "mldsa65-ed25519", typ: ACTIVATION_REQUEST_TYP, kid: id.jkt }),
      JSON.stringify({ ...activationPayload(), jwk: { ...id.jwk, priv: id.jwk.pub } }),
      id.privateKey,
    );
    expect(await errorOf(() => verifyActivationRequest(withD, { ...NETWORK, mode: "live" }))).toBe("malformed");
  });

  test("creating with a jwk that does not match the private key fails before anything leaves the instance", async () => {
    const id = await identity();
    const other = await identity();
    const key = { jwk: other.jwk, privateKey: id.privateKey };
    expect(await errorOf(() => createActivationRequest(activationInput(id, { key })))).toBe("bad_signature");
  });

  test("a request of one typ is typ_mismatch as another", async () => {
    const id = await identity();
    const { token } = await createActivationRequest(activationInput(id));
    expect(await errorOf(() => verifyRefreshRequest(token, NETWORK))).toBe("typ_mismatch");
  });
});

describe("claims of the requests (F 4.9 and 4.11)", () => {
  test("lkh and alc together or both absent are malformed", async () => {
    const id = await identity();
    const both = activationPayload({ alc: "n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sbbDwiQ0" });
    const neither = activationPayload({ lkh: undefined });
    for (const payload of [both, neither]) {
      const token = await craft(id, ACTIVATION_REQUEST_TYP, payload);
      expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("malformed");
    }
  });

  test("lkh hashes the full key with its prefix and without spaces; alc the code in uppercase without dashes", async () => {
    expect(await licenseKeyHash(` ${LICENSE_KEY}\n`)).toBe(await sha256(LICENSE_KEY));
    expect(await licenseKeyHash(LICENSE_KEY)).not.toBe(await sha256(LICENSE_KEY.slice("mk_live_".length)));
    expect(await activationCodeHash("ab7k-9qzx -w2m4")).toBe(await sha256("AB7K9QZXW2M4"));
    expect(await codeOf(() => licenseKeyHash("  "))).toBe("malformed");
    expect(await codeOf(() => activationCodeHash("--"))).toBe("malformed");
    const id = await identity();
    const created = await createActivationRequest(activationInput(id, { credential: { activationCode: "ab7k-9qzx" } }));
    const { claims } = await verifyActivationRequest(created.token, { ...NETWORK, mode: "live" });
    expect(claims.alc).toBe(await sha256("AB7K9QZX"));
    expect(claims.lkh).toBeUndefined();
  });

  test("a stored lkh signs the same claim as the key it came from, and a malformed one is rejected", async () => {
    const id = await identity();
    const lkh = await licenseKeyHash(LICENSE_KEY);
    const created = await createActivationRequest(activationInput(id, { credential: { licenseKeyHash: lkh } }));
    const { claims } = await verifyActivationRequest(created.token, { ...NETWORK, mode: "live" });
    expect([claims.lkh, claims.alc]).toEqual([lkh, undefined]);
    const malformed = activationInput(id, { credential: { licenseKeyHash: "not-a-hash" } });
    expect(await codeOf(() => createActivationRequest(malformed))).toBe("malformed");
  });

  test("labels, usage, hostname and version beyond their caps are too_large, both creating and verifying", async () => {
    const id = await identity();
    const labels = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`label${index}`, "x"]));
    const usage = Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`counter${index}`, index]));
    const oversized: Record<string, unknown>[] = [
      { labels },
      { labels: { edition: "x".repeat(65) } },
      { usage },
      { hostname: "h".repeat(254) },
      { hostname: "ñ".repeat(127) },
      { version: "v".repeat(65) },
    ];
    for (const extra of oversized) {
      const token = await craft(id, ACTIVATION_REQUEST_TYP, activationPayload(extra));
      expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("too_large");
      expect(
        await errorOf(() =>
          createActivationRequest(activationInput(id, extra as Partial<CreateActivationRequestInput>)),
        ),
      ).toBe("too_large");
    }
    const atCaps = {
      labels: Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`label${index}`, "x".repeat(64)])),
      usage: Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`counter${index}`, index])),
      hostname: "h".repeat(253),
      version: "v".repeat(64),
    };
    expect(await errorOf(() => createActivationRequest(activationInput(id, atCaps)))).toBe("ok");
  });

  test("wrong types and grammars are malformed: takeover, label values, usage counters, epoch, nonce", async () => {
    const id = await identity();
    const wrong: Record<string, unknown>[] = [
      { takeover: "true" },
      { hostname: "srv-01\nadmin" },
      { hostname: "srv-01\u0000" },
      { hostname: "héte" },
      { takeover: 1 },
      { labels: { edition: "línea" } },
      { labels: { "Bad Key": "x" } },
      { labels: { edition: 1 } },
      { usage: { seats: -1 } },
      { usage: { seats: 1.5 } },
      { epoch: -1 },
      { epoch: "1" },
      { nonce: "short" },
      { mod: "prod" },
      { lkh: "not-a-hash" },
      { aud: ["prod_01JB7P9K2A"] },
    ];
    for (const extra of wrong) {
      const token = await craft(id, ACTIVATION_REQUEST_TYP, activationPayload(extra));
      expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("malformed");
    }
  });

  test("a trial request needs a returnUrl of the 5.3 grammar or http loopback and a valid email", async () => {
    const id = await identity();
    const base = { key: id.key, product: PRODUCT, epoch: 0, now: NOW };
    for (const returnUrl of ["http://shop.acme.example", "https://user@shop.acme.example", "javascript:alert(1)"]) {
      expect(await errorOf(() => createTrialRequest({ ...base, returnUrl }))).toBe("malformed");
    }
    const returnUrl = "https://shop.acme.example/return";
    expect(await errorOf(() => createTrialRequest({ ...base, returnUrl, email: "not-an-email" }))).toBe("malformed");
    expect(await errorOf(() => createTrialRequest({ ...base, returnUrl, email: `${"a".repeat(250)}@a.io` }))).toBe(
      "too_large",
    );
  });

  test("the email grammar accepts and rejects the same addresses as the zod schema of the request", () => {
    const samples = [
      "ops@acme.example",
      "a.b+c@x-y.io",
      "o'neil@acme.co",
      ".a@acme.io",
      "a@-acme.io",
      "a@acme",
      "a b@c.io",
    ];
    expect(samples.map((email) => EMAIL.test(email))).toEqual(samples.map((email) => z.regexes.email.test(email)));
    expect(samples.map((email) => EMAIL.test(email))).toEqual([true, true, true, false, false, false, false]);
  });

  test("an issuer request only asks for capabilities of the closed list and * alone", async () => {
    const id = await identity();
    const want = { cap: ["license.issue"], features: ["*"], limits: {}, mdl: 1, mac: 1 };
    const wrong: Record<string, unknown>[] = [
      { want: { ...want, cap: ["future.capability"] } },
      { want: { ...want, cap: ["license.issue", "license.issue"] } },
      { want: { ...want, features: ["*", "sso"] } },
      { want: { ...want, mdl: undefined } },
      { sub: "iss 1" },
      { sub: "iss_1" },
      { sub: "act_01JB7R3N5Y6Z7A8B9C0D1E2F3G".toLowerCase() },
    ];
    for (const extra of wrong) {
      const token = await craft(id, ISSUER_REQUEST_TYP, {
        aud: PRODUCT,
        mod: "live",
        iat: NOW,
        nonce: NONCE,
        want,
        ...extra,
      });
      expect(await errorOf(() => verifyIssuerRequest(token, { product: PRODUCT, mode: "live", now: NOW }))).toBe(
        "malformed",
      );
    }
  });
  test("the issuer request sub has the iss_ and ULID grammar in the verifier and in the schema", async () => {
    const id = await identity();
    const want = { cap: ["license.issue" as const], features: ["*"], limits: {}, mdl: 1, mac: 1 };
    const created = await createIssuerRequest({
      key: id.key,
      product: PRODUCT,
      mode: "live",
      sub: ISSUER_SUB,
      now: NOW,
      want,
    });
    const payload = parseCompactJws(created.token, ISSUER_REQUEST_TYP).payload;
    expect(issuerRequestSchema.safeParse(payload).success).toBe(true);
    expect(issuerRequestSchema.safeParse({ ...payload, sub: "iss_01JB7Q2M4X" }).success).toBe(false);
    expect(
      await errorOf(() =>
        createIssuerRequest({ key: id.key, product: PRODUCT, mode: "live", sub: "iss_01JB7Q2M4X", now: NOW, want }),
      ),
    ).toBe("malformed");
  });
});

describe("audience, mode, replay and epoch (F 4.4.1, 4.9 and 5.13)", () => {
  test("another product is wrong_audience and another mode is mode_mismatch", async () => {
    const id = await identity();
    const { token } = await createActivationRequest(activationInput(id, { mode: "test" }));
    expect(
      await errorOf(() => verifyActivationRequest(token, { ...NETWORK, product: "prod_other", mode: "test" })),
    ).toBe("wrong_audience");
    expect(await errorOf(() => verifyActivationRequest(token, { ...NETWORK, mode: "live" }))).toBe("mode_mismatch");
    const want = { cap: ["license.issue" as const], features: ["*"], limits: {}, mdl: 1, mac: 1 };
    const issuer = await createIssuerRequest({ key: id.key, product: PRODUCT, mode: "test", now: NOW, want });
    expect(await errorOf(() => verifyIssuerRequest(issuer.token, { product: PRODUCT, mode: "live", now: NOW }))).toBe(
      "mode_mismatch",
    );
  });

  test("a request whose fingerprint was already accepted is replayed_request", async () => {
    const id = await identity();
    const { token, fingerprint } = await createActivationRequest(activationInput(id));
    const options = { ...NETWORK, mode: "live" as const };
    expect(await errorOf(() => verifyActivationRequest(token, { ...options, seenHashes: [fingerprint] }))).toBe(
      "replayed_request",
    );
    expect(
      await errorOf(() => verifyActivationRequest(token, { ...options, seenHashes: [`${"A".repeat(42)}A`] })),
    ).toBe("ok");
    expect(await errorOf(() => verifyActivationRequest(token, { ...options, seenHashes: ["other"] }))).toBe(
      "invalid_config",
    );
    expect(await errorOf(() => verifyActivationRequest(token, { ...options, product: "not an id" }))).toBe(
      "invalid_config",
    );
    const deactivation = await createDeactivationRequest({
      key: id.key,
      product: PRODUCT,
      sub: ACTIVATION,
      epoch: 0,
      now: NOW,
    });
    expect(
      await errorOf(() =>
        verifyDeactivationRequest(deactivation.token, { ...FILE, seenHashes: [deactivation.fingerprint] }),
      ),
    ).toBe("replayed_request");
  });

  test("takeover only wins with a greater epoch and a newer iat; without takeover the epoch must match", async () => {
    const id = await identity();
    const activationAt = async (epoch: number, takeover: boolean, lastIat: number, stored: number) => {
      const { token } = await createActivationRequest(activationInput(id, { epoch, takeover }));
      const activation = { epoch: stored, lastIat };
      return errorOf(() => verifyActivationRequest(token, { ...FILE, mode: "live", activation }));
    };
    expect(await activationAt(2, false, NOW - 10, 2)).toBe("ok");
    expect(await activationAt(3, false, NOW - 10, 2)).toBe("epoch_conflict");
    expect(await activationAt(3, true, NOW - 10, 2)).toBe("ok");
    expect(await activationAt(2, true, NOW - 10, 2)).toBe("epoch_conflict");
    expect(await activationAt(1, true, NOW - 10, 2)).toBe("epoch_conflict");
    expect(await activationAt(3, true, NOW, 2)).toBe("epoch_conflict");
    const refresh = await createRefreshRequest({
      key: id.key,
      product: PRODUCT,
      sub: ACTIVATION,
      epoch: 5,
      takeover: true,
      now: NOW,
    });
    const activation = { epoch: 4, lastIat: NOW - 1 };
    expect(await errorOf(() => verifyRefreshRequest(refresh.token, { ...FILE, activation }))).toBe("ok");
    expect(
      await errorOf(() => verifyRefreshRequest(refresh.token, { ...FILE, activation: { ...activation, epoch: 5 } })),
    ).toBe("epoch_conflict");
  });
});
