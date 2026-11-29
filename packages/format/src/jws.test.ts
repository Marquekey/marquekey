import { describe, expect, test } from "bun:test";
import { GROUP_ORDER, type SigningKey, sign } from "./composite.ts";
import { encodeBase64url, utf8 } from "./encoding.ts";
import { JWS_DOMAIN, parseCompactJws, signCompactJws, verifyCompactJws } from "./jws.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { codeOf, generateKey, scalarOf, withScalar } from "./testing/helpers.ts";

const KID = "iss_01JB7Q2M4X";
const PAYLOAD = '{"iss":"iss_01JB7Q2M4X","sub":"lic_01JB7Q2M4X"}';
const HEADER = `{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${KID}"}`;

const MLDSA_SIGNATURE_BYTES = 3309;

async function forge(header: string, payload: string, privateKey: SigningKey): Promise<string> {
  const signingInput = `${encodeBase64url(utf8(header))}.${encodeBase64url(utf8(payload))}`;
  return `${signingInput}.${await sign(privateKey, JWS_DOMAIN, utf8(signingInput))}`;
}

function segments(token: string): [string, string, string] {
  const [header = "", payload = "", signature = ""] = token.split(".");
  return [header, payload, signature];
}

describe("strict compact JWS (F 4.1)", () => {
  test("a signed document verifies with its key and carries exactly alg, typ and kid", async () => {
    const { privateKey, publicKey } = await generateKey();
    const token = await signCompactJws(
      { typ: "license+jwt", kid: KID, payload: { iss: KID, sub: "lic_01JB7Q2M4X" } },
      privateKey,
    );
    expect(Buffer.from(segments(token)[0], "base64url").toString()).toBe(HEADER);
    const jws = await verifyCompactJws(token, "license+jwt", publicKey);
    expect(jws.header).toEqual({ alg: "mldsa65-ed25519", typ: "license+jwt", kid: KID });
    expect(segments(token)[2].length).toBe(4498);
    expect(jws.payload).toEqual({ iss: KID, sub: "lic_01JB7Q2M4X" });
  });

  test("the three header members are accepted in any order", async () => {
    const { privateKey, publicKey } = await generateKey();
    const token = await forge(`{"kid":"${KID}","typ":"license+jwt","alg":"mldsa65-ed25519"}`, PAYLOAD, privateKey);
    expect((await verifyCompactJws(token, "license+jwt", publicKey)).header.kid).toBe(KID);
  });

  test("another key, an altered payload and an altered signature are bad_signature", async () => {
    const { privateKey, publicKey } = await generateKey();
    const other = await generateKey();
    const token = await forge(HEADER, PAYLOAD, privateKey);
    expect(await codeOf(() => verifyCompactJws(token, "license+jwt", other.publicKey))).toBe("bad_signature");
    const [header, payload, signature] = segments(token);
    const altered = `${header}.${encodeBase64url(utf8(PAYLOAD.replace("lic_", "lix_")))}.${signature}`;
    expect(await codeOf(() => verifyCompactJws(altered, "license+jwt", publicKey))).toBe("bad_signature");
    const bytes = Buffer.from(signature, "base64url");
    bytes[10] = (bytes[10] ?? 0) ^ 1;
    const flipped = `${header}.${payload}.${encodeBase64url(bytes)}`;
    expect(await codeOf(() => verifyCompactJws(flipped, "license+jwt", publicKey))).toBe("bad_signature");
  });

  test("an Ed25519 part with a non-canonical S, or a small-order Ed25519 half with a universal signature, is bad_signature", async () => {
    const { privateKey, publicKey } = await generateKey();
    const [header, payload, signature] = segments(await forge(HEADER, PAYLOAD, privateKey));
    const bytes = new Uint8Array(Buffer.from(signature, "base64url"));
    const mldsa = bytes.subarray(0, MLDSA_SIGNATURE_BYTES);
    const ed25519 = bytes.subarray(MLDSA_SIGNATURE_BYTES);
    const malleatedPart = withScalar(ed25519, scalarOf(ed25519) + GROUP_ORDER);
    const malleated = `${header}.${payload}.${encodeBase64url(new Uint8Array([...mldsa, ...malleatedPart]))}`;
    expect(await codeOf(() => verifyCompactJws(malleated, "license+jwt", publicKey))).toBe("bad_signature");
    const identity = new Uint8Array(publicKey);
    identity.fill(0, publicKey.length - 32);
    identity[publicKey.length - 32] = 1;
    const universal = new Uint8Array(64);
    universal[0] = 1;
    const forged = `${header}.${payload}.${encodeBase64url(new Uint8Array([...mldsa, ...universal]))}`;
    expect(await codeOf(() => verifyCompactJws(forged, "license+jwt", identity))).toBe("bad_signature");
  });

  test("alg EdDSA with an Ed25519 signature is unsupported_alg (PQ test 12)", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const eddsaHeader = `{"alg":"EdDSA","typ":"license+jwt","kid":"${KID}"}`;
    const signingInput = `${encodeBase64url(utf8(eddsaHeader))}.${encodeBase64url(utf8(PAYLOAD))}`;
    const signature = new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, utf8(signingInput)),
    );
    const token = `${signingInput}.${encodeBase64url(signature)}`;
    const { publicKey } = await generateKey();
    expect(await codeOf(() => verifyCompactJws(token, "license+jwt", publicKey))).toBe("unsupported_alg");
    expect(await codeOf(() => parseCompactJws(token, "license+jwt"))).toBe("unsupported_alg");
  });

  test("alg none and HS256 with the public key as secret are unsupported_alg", async () => {
    const { publicKey } = await generateKey();
    const noneHeader = `{"alg":"none","typ":"license+jwt","kid":"${KID}"}`;
    const unsigned = `${encodeBase64url(utf8(noneHeader))}.${encodeBase64url(utf8(PAYLOAD))}.`;
    expect(await codeOf(() => verifyCompactJws(unsigned, "license+jwt", publicKey))).toBe("unsupported_alg");
    const hmacHeader = `{"alg":"HS256","typ":"license+jwt","kid":"${KID}"}`;
    const signingInput = `${encodeBase64url(utf8(hmacHeader))}.${encodeBase64url(utf8(PAYLOAD))}`;
    const secret = await crypto.subtle.importKey("raw", publicKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", secret, utf8(signingInput)));
    const hmac = `${signingInput}.${encodeBase64url(mac)}`;
    expect(await codeOf(() => verifyCompactJws(hmac, "license+jwt", publicKey))).toBe("unsupported_alg");
  });

  test("crit is crit_present and any other extra or missing header member is malformed", async () => {
    const { privateKey, publicKey } = await generateKey();
    const withCrit = await forge(
      `{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${KID}","crit":["exp"]}`,
      PAYLOAD,
      privateKey,
    );
    expect(await codeOf(() => verifyCompactJws(withCrit, "license+jwt", publicKey))).toBe("crit_present");
    for (const member of ['"jwk":{}', '"x5c":[]', '"b64":false', '"jku":"https://a.test"', '"x5u":"https://a.test"']) {
      const token = await forge(
        `{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${KID}",${member}}`,
        PAYLOAD,
        privateKey,
      );
      expect(await codeOf(() => verifyCompactJws(token, "license+jwt", publicKey))).toBe("malformed");
    }
    for (const header of [
      '{"alg":"mldsa65-ed25519","typ":"license+jwt"}',
      `{"typ":"license+jwt","kid":"${KID}"}`,
      `{"alg":"mldsa65-ed25519","kid":"${KID}"}`,
      '{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"bad kid"}',
      `{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${"k".repeat(FORMAT_LIMITS.keyBytes + 1)}"}`,
    ]) {
      const token = await forge(header, PAYLOAD, privateKey);
      expect(await codeOf(() => verifyCompactJws(token, "license+jwt", publicKey))).toBe("malformed");
    }
  });

  test("header checks run in the order crit_present, unsupported_alg, typ_mismatch, malformed", async () => {
    const { privateKey } = await generateKey();
    const cases = [
      [`{"alg":"none","typ":"license+jwt","kid":"${KID}","crit":["exp"]}`, "crit_present"],
      [`{"alg":"mldsa65-ed25519","typ":"issuer+jwt","kid":"${KID}","crit":["exp"]}`, "crit_present"],
      [`{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${KID}","crit":["exp"],"jku":"x"}`, "crit_present"],
      [`{"alg":"HS256","typ":"issuer+jwt","kid":"${KID}"}`, "unsupported_alg"],
      [`{"alg":"HS256","typ":"license+jwt","kid":"${KID}","jku":"x"}`, "unsupported_alg"],
      [`{"alg":"mldsa65-ed25519","typ":"issuer+jwt","kid":"${KID}","jku":"x"}`, "typ_mismatch"],
      [`{"typ":"issuer+jwt","kid":"${KID}"}`, "typ_mismatch"],
      [`{"typ":"license+jwt","kid":"${KID}","x5u":"x"}`, "malformed"],
    ] as const;
    for (const [header, code] of cases) {
      const token = await forge(header, PAYLOAD, privateKey);
      expect({ header, code: await codeOf(() => parseCompactJws(token, "license+jwt")) }).toEqual({ header, code });
    }
    const badHeaderAndPayload = await forge(
      `{"alg":"none","typ":"license+jwt","kid":"${KID}"}`,
      '{"a":1,"a":2}',
      privateKey,
    );
    expect(await codeOf(() => parseCompactJws(badHeaderAndPayload, "license+jwt"))).toBe("unsupported_alg");
  });

  test("typ is compared byte by byte", async () => {
    const { privateKey, publicKey } = await generateKey();
    for (const typ of ["application/license+jwt", "License+JWT", "issuer+jwt", "license+jwt "]) {
      const token = await forge(`{"alg":"mldsa65-ed25519","typ":"${typ}","kid":"${KID}"}`, PAYLOAD, privateKey);
      expect(await codeOf(() => verifyCompactJws(token, "license+jwt", publicKey))).toBe("typ_mismatch");
    }
  });

  test("duplicate keys in the header or the payload are malformed", async () => {
    const { privateKey, publicKey } = await generateKey();
    const duplicates = [
      await forge(`{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"${KID}","kid":"${KID}"}`, PAYLOAD, privateKey),
      await forge(
        `{"alg":"mldsa65-ed25519","\\u0061lg":"mldsa65-ed25519","typ":"license+jwt","kid":"${KID}"}`,
        PAYLOAD,
        privateKey,
      ),
      await forge(HEADER, '{"sub":"lic_a","sub":"lic_b"}', privateKey),
    ];
    for (const token of duplicates) {
      expect(await codeOf(() => verifyCompactJws(token, "license+jwt", publicKey))).toBe("malformed");
    }
  });

  test("padding or non-canonical base64url in any segment is malformed", async () => {
    const { privateKey, publicKey } = await generateKey();
    const [header, payload, signature] = segments(await forge(HEADER, PAYLOAD, privateKey));
    const lastSignatureChar = signature.at(-1) === "A" ? "B" : "C";
    for (const variant of [
      `${header}=.${payload}.${signature}`,
      `${header}.${payload}==.${signature}`,
      `${header}.${payload}.${signature}==`,
      `${header}.${payload}.${signature.slice(0, -1)}${lastSignatureChar}`,
      `${header}.${payload.replace(/./, "+")}.${signature}`,
    ]) {
      expect(await codeOf(() => verifyCompactJws(variant, "license+jwt", publicKey))).toBe("malformed");
    }
  });

  test("a signature that is not exactly 3373 bytes is malformed before any key is used", async () => {
    const { privateKey } = await generateKey();
    const [header, payload, signature] = segments(await forge(HEADER, PAYLOAD, privateKey));
    const bytes = Buffer.from(signature, "base64url");
    for (const length of [0, 64, 3372, 3374]) {
      const resized = new Uint8Array(length);
      resized.set(bytes.subarray(0, Math.min(length, 3373)));
      const token = `${header}.${payload}.${encodeBase64url(resized)}`;
      expect(await codeOf(() => parseCompactJws(token, "license+jwt"))).toBe("malformed");
    }
  });

  test("a token with other than three segments is malformed and one over 96 KiB is too_large", async () => {
    const { privateKey, publicKey } = await generateKey();
    const token = await forge(HEADER, PAYLOAD, privateKey);
    expect(await codeOf(() => verifyCompactJws(`${token}.`, "license+jwt", publicKey))).toBe("malformed");
    const twoSegments = token.split(".").slice(0, 2).join(".");
    expect(await codeOf(() => verifyCompactJws(twoSegments, "license+jwt", publicKey))).toBe("malformed");
    const huge = await forge(HEADER, `{"pad":"${"a".repeat(FORMAT_LIMITS.jwsBytes)}"}`, privateKey);
    expect(await codeOf(() => verifyCompactJws(huge, "license+jwt", publicKey))).toBe("too_large");
  });

  test("signing refuses an invalid kid and a document that would exceed 96 KiB", async () => {
    const { privateKey } = await generateKey();
    const badKid = { typ: "license+jwt", kid: "bad kid", payload: {} };
    expect(await codeOf(() => signCompactJws(badKid, privateKey))).toBe("malformed");
    const huge = { typ: "license+jwt", kid: KID, payload: { pad: "a".repeat(FORMAT_LIMITS.jwsBytes) } };
    expect(await codeOf(() => signCompactJws(huge, privateKey))).toBe("too_large");
  });
});
