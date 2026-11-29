import { describe, expect, test } from "bun:test";
import { verify } from "./composite.ts";
import { instanceRequestCanonSchema, instanceSignatureSchema } from "./documents/signature.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { INSTANCE_HEADERS, UNSIGNED_INSTANCE_ROUTES } from "./grammar.ts";
import {
  type InstanceRequestHeaders,
  instanceRequestFingerprint,
  readInstanceRequestHeaders,
  type SignInstanceRequestInput,
  signInstanceRequest,
  verifyInstanceRequest,
} from "./instance-request.ts";
import { publicKeyToJwk, thumbprint } from "./keys.ts";
import { RequestError } from "./request-support.ts";
import { NOW } from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";

const LICENSE = "lic_01JB7R3N5Y";

function holds(publicKey: Uint8Array, signature: string, canon: string): Promise<boolean> {
  return verify(publicKey, "instance-request:v1", utf8(canon), signature).then(
    () => true,
    () => false,
  );
}
const URL_PATH = "/v1/instance/refresh?b=2&a=1";
const BODY = '{"version":"2.4.0"}';
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

async function identity() {
  const pair = await generateKey();
  return { ...pair, jwk: publicKeyToJwk(pair.publicKey), jkt: await thumbprint(pair.publicKey) };
}

type Identity = Awaited<ReturnType<typeof identity>>;

async function sha256Of(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text)));
}

async function canonFingerprint(id: Identity, nonce: string): Promise<string> {
  const bodyHash = [...(await sha256Of(BODY))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const canon = ["MK-SIG1", "POST", URL_PATH, LICENSE, id.jkt, "3", String(NOW), nonce, bodyHash].join("\n");
  return encodeBase64url(await sha256Of(canon));
}

function signWith(id: Identity, overrides: Partial<SignInstanceRequestInput> = {}) {
  return signInstanceRequest({
    method: "POST",
    url: URL_PATH,
    body: BODY,
    license: LICENSE,
    epoch: 3,
    jwk: id.jwk,
    privateKey: id.privateKey,
    now: NOW,
    ...overrides,
  });
}

function verifyWith(
  id: Identity,
  headers: InstanceRequestHeaders | Headers | Record<string, string | undefined>,
  overrides: { method?: string; url?: string; body?: string | Uint8Array; now?: number } = {},
) {
  return verifyInstanceRequest({
    method: "POST",
    url: URL_PATH,
    body: BODY,
    headers,
    jwk: id.jwk,
    now: NOW,
    ...overrides,
  });
}

async function errorOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    return error instanceof RequestError ? `request:${error.code}` : codeOf(() => Promise.reject(error));
  }
}

function replace(headers: InstanceRequestHeaders, name: keyof InstanceRequestHeaders, value: string) {
  return { ...headers, [name]: value };
}

describe("instance request signature MK-SIG1 (F 4.8)", () => {
  test("a signed request verifies and returns what the server records: license, jkt, epoch, timestamp, nonce and the canon fingerprint", async () => {
    const id = await identity();
    const headers = await signWith(id);
    expect(Object.keys(headers).sort()).toEqual(Object.values(INSTANCE_HEADERS).sort());
    const parsed = instanceSignatureSchema.parse({
      key: headers["Marquekey-Instance-Key"],
      license: headers["Marquekey-Instance-License"],
      timestamp: headers["Marquekey-Instance-Timestamp"],
      nonce: headers["Marquekey-Instance-Nonce"],
      signature: headers["Marquekey-Instance-Signature"],
      epoch: headers["Marquekey-Instance-Epoch"],
    });
    const verified = await verifyWith(id, headers);
    expect(verified).toEqual({
      license: LICENSE,
      jkt: id.jkt,
      epoch: 3,
      timestamp: NOW,
      nonce: parsed.nonce,
      fingerprint: await canonFingerprint(id, parsed.nonce),
    });
    expect(await instanceRequestFingerprint({ method: "post", url: URL_PATH, body: BODY, headers })).toBe(
      verified.fingerprint,
    );
    expect(await instanceRequestFingerprint({ method: "POST", url: URL_PATH, body: "{}", headers })).not.toBe(
      verified.fingerprint,
    );
    expect([parsed.key, parsed.license, parsed.timestamp, parsed.epoch]).toEqual([id.jkt, LICENSE, NOW, 3]);
  });

  test("the canon is byte for byte the text of 4.8: nine lines, no trailing newline, lowercase hex of the body", async () => {
    const id = await identity();
    const headers = await signWith(id, { method: "post" });
    const nonce = headers["Marquekey-Instance-Nonce"];
    const bodySha256 = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(BODY)));
    const bodyHex = [...bodySha256].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const canon = ["MK-SIG1", "POST", URL_PATH, LICENSE, id.jkt, "3", String(NOW), nonce, bodyHex].join("\n");
    expect(
      instanceRequestCanonSchema.safeParse({
        method: "POST",
        target: URL_PATH,
        license: LICENSE,
        jkt: id.jkt,
        epoch: 3,
        timestamp: NOW,
        nonce,
        bodySha256: bodyHex,
      }).success,
    ).toBe(true);
    const signature = headers["Marquekey-Instance-Signature"];
    expect(signature.length).toBe(4498);
    expect(await holds(id.publicKey, signature, canon)).toBe(true);
    expect(await holds(id.publicKey, signature, `${canon}\n`)).toBe(false);
  });

  test("an empty or missing body hashes the empty string", async () => {
    const id = await identity();
    const headers = await signWith(id, { method: "GET", body: undefined });
    const canon = [
      "MK-SIG1",
      "GET",
      URL_PATH,
      LICENSE,
      id.jkt,
      "3",
      String(NOW),
      headers["Marquekey-Instance-Nonce"],
      EMPTY_SHA256,
    ].join("\n");
    expect(await holds(id.publicKey, headers["Marquekey-Instance-Signature"], canon)).toBe(true);
    expect(await errorOf(() => verifyWith(id, headers, { method: "GET", body: "" }))).toBe("ok");
    expect(await errorOf(() => verifyWith(id, headers, { method: "GET", body: new Uint8Array() }))).toBe("ok");
  });

  test("changing any field of the canon breaks the signature", async () => {
    const id = await identity();
    const other = await identity();
    const headers = await signWith(id);
    const alterations: Array<[string, () => Promise<unknown>]> = [
      ["method", () => verifyWith(id, headers, { method: "PUT" })],
      ["path", () => verifyWith(id, headers, { url: "/v1/instance/heartbeat?b=2&a=1" })],
      ["query", () => verifyWith(id, headers, { url: "/v1/instance/refresh?a=1&b=2" })],
      ["body", () => verifyWith(id, headers, { body: '{"version":"2.4.1"}' })],
      ["license", () => verifyWith(id, replace(headers, "Marquekey-Instance-License", "lic_01JB7R3N5Z"))],
      ["key", () => verifyWith(other, replace(headers, "Marquekey-Instance-Key", other.jkt))],
      ["key header only", () => verifyWith(id, replace(headers, "Marquekey-Instance-Key", other.jkt))],
      ["epoch", () => verifyWith(id, replace(headers, "Marquekey-Instance-Epoch", "4"))],
      ["timestamp", () => verifyWith(id, replace(headers, "Marquekey-Instance-Timestamp", String(NOW + 1)))],
      ["nonce", () => verifyWith(id, replace(headers, "Marquekey-Instance-Nonce", "AAAAAAAAAAAAAAAAAAAAAA"))],
    ];
    for (const [field, run] of alterations) {
      expect(`${field}: ${await errorOf(run)}`).toBe(`${field}: bad_signature`);
    }
  });

  test("a signature made with another key does not verify against the stored JWK", async () => {
    const id = await identity();
    const stranger = await identity();
    const forged = await signWith(id, { privateKey: stranger.privateKey });
    expect(await errorOf(() => verifyWith(id, forged))).toBe("bad_signature");
    const own = await signWith(stranger);
    expect(await errorOf(() => verifyWith(id, own))).toBe("bad_signature");
  });

  test("the timestamp is accepted up to 300 seconds on each side and rejected one second beyond", async () => {
    const id = await identity();
    const headers = await signWith(id);
    expect(await errorOf(() => verifyWith(id, headers, { now: NOW + 300 }))).toBe("ok");
    expect(await errorOf(() => verifyWith(id, headers, { now: NOW - 300 }))).toBe("ok");
    expect(await errorOf(() => verifyWith(id, headers, { now: NOW + 301 }))).toBe("request:clock_skew");
    expect(await errorOf(() => verifyWith(id, headers, { now: NOW - 301 }))).toBe("request:clock_skew");
    const error = await verifyWith(id, headers, { now: NOW + 301 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequestError);
    expect((error as RequestError).timestamp).toBe(NOW);
  });

  test("the clock is injectable and an invalid clock is a configuration error", async () => {
    const id = await identity();
    expect(await errorOf(() => signWith(id, { now: -1 }))).toBe("invalid_config");
    expect(await errorOf(() => verifyWith(id, {}, { now: 1.5 }))).toBe("invalid_config");
    const headers = await signWith(id, { now: undefined });
    const timestamp = Number(headers["Marquekey-Instance-Timestamp"]);
    expect(Math.abs(timestamp - Math.floor(Date.now() / 1000))).toBeLessThan(5);
  });

  test("every request carries a fresh 16-byte nonce", async () => {
    const id = await identity();
    const nonces = new Set<string>();
    for (let index = 0; index < 32; index++) {
      const nonce = (await signWith(id))["Marquekey-Instance-Nonce"];
      expect(decodeBase64url(nonce)).toHaveLength(16);
      nonces.add(nonce);
    }
    expect(nonces.size).toBe(32);
  });

  test("an injected nonce fixes every header but the hedged signature; an invalid one is refused", async () => {
    const id = await identity();
    const nonce = "Zb3kW9pQ2xY7vN4mL8rT1g";
    const first = await signWith(id, { nonce });
    const second = await signWith(id, { nonce });
    const { "Marquekey-Instance-Signature": firstSignature, ...firstRest } = first;
    const { "Marquekey-Instance-Signature": secondSignature, ...secondRest } = second;
    expect(firstRest).toEqual(secondRest);
    expect(firstSignature).not.toBe(secondSignature);
    expect((await verifyWith(id, second)).nonce).toBe(nonce);
    expect(first["Marquekey-Instance-Nonce"]).toBe(nonce);
    expect((await verifyWith(id, first)).nonce).toBe(nonce);
    for (const invalid of ["", "A".repeat(21), "AAAAAAAAAAAAAAAAAAAAAB", "AAAAAAAAAAAAAAAAAAAA+A"]) {
      expect(`${invalid}: ${await errorOf(() => signWith(id, { nonce: invalid }))}`).toBe(`${invalid}: malformed`);
    }
  });

  test("the header parser returns validated values so the server can find the JWK by (license, jkt)", async () => {
    const id = await identity();
    const headers = await signWith(id);
    expect(readInstanceRequestHeaders(new Headers(headers))).toEqual({
      license: LICENSE,
      jkt: id.jkt,
      epoch: 3,
      timestamp: NOW,
      nonce: headers["Marquekey-Instance-Nonce"],
      signature: headers["Marquekey-Instance-Signature"],
    });
    expect(
      await errorOf(async () => readInstanceRequestHeaders({ ...headers, "Marquekey-Instance-Epoch": "03" })),
    ).toBe("malformed");
  });

  test("the target is the suffix from the first /v1/instance/, whatever the base path, host or proxy", async () => {
    const id = await identity();
    const headers = await signWith(id, { url: "https://licenses.example.com/base/v1/instance/refresh?b=2&a=1" });
    expect(await errorOf(() => verifyWith(id, headers))).toBe("ok");
    expect(await errorOf(() => verifyWith(id, headers, { url: "/proxy/v1/instance/refresh?b=2&a=1" }))).toBe("ok");
    const nested = await signWith(id, { url: "/v1/instance/v1/instance/refresh" });
    expect(await errorOf(() => verifyWith(id, nested, { url: "/v1/instance/refresh" }))).toBe("bad_signature");
  });

  test("a url without /v1/instance/ in its path, with a fragment, spaces or control characters is malformed", async () => {
    const id = await identity();
    for (const url of [
      "/v2/instance/refresh",
      "/other?next=/v1/instance/refresh",
      "/v1/instance/refresh#x",
      "/v1/instance/re fresh",
      "/v1/instance/refresh\nPOST",
      "/v1/instance/réfresh",
    ]) {
      expect(`${url}: ${await errorOf(() => signWith(id, { url }))}`).toBe(`${url}: malformed`);
    }
  });

  test("the routes without signature are refused on both sides, with or without query or trailing slash", async () => {
    const id = await identity();
    const headers = await signWith(id);
    for (const route of UNSIGNED_INSTANCE_ROUTES) {
      for (const url of [`/v1/instance/${route}`, `/base/v1/instance/${route}/?x=1`]) {
        expect(`${url}: ${await errorOf(() => signWith(id, { url }))}`).toBe(`${url}: malformed`);
        expect(`${url}: ${await errorOf(() => verifyWith(id, headers, { url }))}`).toBe(`${url}: malformed`);
      }
    }
    expect(await errorOf(() => signWith(id, { url: "/v1/instance/heartbeat" }))).toBe("ok");
    expect(await errorOf(() => signWith(id, { url: "/v1/instance/deactivate" }))).toBe("ok");
  });

  test("headers are read case-insensitively from a Headers object or a plain record", async () => {
    const id = await identity();
    const headers = await signWith(id);
    expect(await errorOf(() => verifyWith(id, new Headers(headers)))).toBe("ok");
    const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    expect(await errorOf(() => verifyWith(id, lower))).toBe("ok");
  });

  test("missing, repeated or non-canonical headers are malformed", async () => {
    const id = await identity();
    const headers = await signWith(id);
    const { "Marquekey-Instance-Epoch": _epoch, ...withoutEpoch } = headers;
    const repeated = new Headers(headers);
    repeated.append("Marquekey-Instance-Nonce", "AAAAAAAAAAAAAAAAAAAAAA");
    const nonce = headers["Marquekey-Instance-Nonce"];
    const cases: Array<[string, Record<string, string | undefined> | Headers]> = [
      ["no epoch", withoutEpoch],
      ["repeated in Headers", repeated],
      ["repeated in a record", { ...headers, "marquekey-instance-epoch": "3" }],
      ["epoch with leading zero", replace(headers, "Marquekey-Instance-Epoch", "03")],
      ["negative epoch", replace(headers, "Marquekey-Instance-Epoch", "-1")],
      ["epoch over 2^53", replace(headers, "Marquekey-Instance-Epoch", "9007199254740993")],
      ["timestamp with exponent", replace(headers, "Marquekey-Instance-Timestamp", "1e9")],
      ["timestamp with spaces", replace(headers, "Marquekey-Instance-Timestamp", ` ${NOW}`)],
      ["nonce of 15 bytes", replace(headers, "Marquekey-Instance-Nonce", nonce.slice(0, 20))],
      ["non-canonical nonce", replace(headers, "Marquekey-Instance-Nonce", "AAAAAAAAAAAAAAAAAAAAAB")],
      ["signature of 63 bytes", replace(headers, "Marquekey-Instance-Signature", "A".repeat(84))],
      [
        "signature of 4497 characters",
        replace(headers, "Marquekey-Instance-Signature", headers["Marquekey-Instance-Signature"].slice(0, -1)),
      ],
      ["Ed25519 signature alone", replace(headers, "Marquekey-Instance-Signature", `${"A".repeat(85)}A`)],
      ["license outside the id grammar", replace(headers, "Marquekey-Instance-License", "lic 1")],
      ["key that is not a thumbprint", replace(headers, "Marquekey-Instance-Key", "short")],
    ];
    for (const [name, source] of cases) {
      expect(`${name}: ${await errorOf(() => verifyWith(id, source))}`).toBe(`${name}: malformed`);
    }
  });

  test("the method is uppercase ASCII letters; anything else is malformed", async () => {
    const id = await identity();
    const headers = await signWith(id, { method: "post" });
    expect(await errorOf(() => verifyWith(id, headers, { method: "POST" }))).toBe("ok");
    for (const method of ["", "PO ST", "POST\n", "PÖST"]) {
      expect(await errorOf(() => signWith(id, { method }))).toBe("malformed");
      expect(await errorOf(() => verifyWith(id, headers, { method }))).toBe("malformed");
    }
  });

  test("the signer refuses a license outside the id grammar, a negative or fractional epoch and a private JWK", async () => {
    const id = await identity();
    expect(await errorOf(() => signWith(id, { license: "lic\n1" }))).toBe("malformed");
    expect(await errorOf(() => signWith(id, { epoch: -1 }))).toBe("malformed");
    expect(await errorOf(() => signWith(id, { epoch: 1.5 }))).toBe("malformed");
    const privateJwk = { ...id.jwk, priv: id.jwk.pub } as SignInstanceRequestInput["jwk"];
    expect(await errorOf(() => signWith(id, { jwk: privateJwk }))).toBe("malformed");
  });

  test("a binary body is hashed as sent", async () => {
    const id = await identity();
    const body = new Uint8Array([0, 255, 10, 13]);
    const headers = await signWith(id, { body });
    expect(await errorOf(() => verifyWith(id, headers, { body }))).toBe("ok");
    expect(await errorOf(() => verifyWith(id, headers, { body: new Uint8Array([0, 255, 10]) }))).toBe("bad_signature");
  });
});
