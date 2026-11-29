import { describe, expect, test } from "bun:test";
import { compactVerify, decodeProtectedHeader, importJWK, jwtVerify } from "jose";
import { signArtifactManifest } from "../src/artifact-manifest.ts";
import { formatBundle } from "../src/bundle.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "../src/encoding.ts";
import { LICENSE_TYP } from "../src/grammar.ts";
import { publicKeyToJwk, thumbprint } from "../src/keys.ts";
import { signLicense } from "../src/license.ts";
import { createActivationRequest } from "../src/requests.ts";
import {
  type Chain,
  createChain,
  DAY,
  ISSUER_SUB,
  NOW,
  PRODUCT,
  signCertificateOf,
  signRawJws,
  signRevocationOf,
} from "../src/testing/documents.ts";
import { codeOf, generateKey } from "../src/testing/helpers.ts";
import { verifyActivationRequest, verifyBundle } from "../src/verify.ts";

const NODE_REJECTING_SMALL_ORDER = 24;
const AT_NOW = { currentDate: new Date(NOW * 1000), algorithms: ["EdDSA"] };

function libraryKey(publicKey: Uint8Array) {
  return importJWK({ ...publicKeyToJwk(publicKey) }, "EdDSA");
}

function payloadOf(token: string): string {
  return new TextDecoder().decode(decodeBase64url(token.split(".")[1] ?? ""));
}

async function libraryAccepts(token: string, publicKey: Uint8Array): Promise<boolean> {
  try {
    await jwtVerify(token, await libraryKey(publicKey), AT_NOW);
    return true;
  } catch {
    return false;
  }
}

function bundleCode(chain: Chain, certificate: string, leaf: string): Promise<string> {
  return codeOf(async () =>
    verifyBundle(await formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf }), { ...chain.config, now: NOW }),
  );
}

describe("a standard JWT library (jose)", () => {
  test("verifies the EdDSA signature of every document we sign", async () => {
    const chain = await createChain();
    const certificate = await signCertificateOf(chain);
    const license = await signLicense(chain.license, chain.issuer.privateKey);
    const verified = await verifyBundle(await formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf: license }), {
      ...chain.config,
      now: NOW,
    });
    expect(verified.state.result).toBe("valid");
    const manifest = await signArtifactManifest(
      {
        iss: ISSUER_SUB,
        aud: chain.license.aud,
        mod: "live",
        sub: "art_01JC0A2B3C4D5E6F7G8H9J0K1M",
        name: "cli",
        iat: NOW,
        exp: NOW + DAY,
        version: "1.0.0",
        channel: "stable",
        pub: NOW - 60,
        files: [{ path: "bin/app", size: 1, sha256: "a".repeat(64) }],
      },
      chain.issuer.privateKey,
    );
    const instance = await generateKey();
    const request = await createActivationRequest({
      key: { jwk: publicKeyToJwk(instance.publicKey), privateKey: instance.privateKey },
      product: chain.license.aud,
      mode: "live",
      credential: { activationCode: "ABCD-EFGH" },
      epoch: 1,
      now: NOW,
    });
    const documents: [string, string, Uint8Array][] = [
      ["certificate", certificate, chain.root.publicKey],
      ["license", license, chain.issuer.publicKey],
      ["manifest", manifest, chain.issuer.publicKey],
      ["revocation", await signRevocationOf(chain), chain.root.publicKey],
      ["request", request.token, instance.publicKey],
    ];
    const other = await generateKey();
    for (const [name, token, publicKey] of documents) {
      expect([name, (await compactVerify(token, await libraryKey(publicKey))).protectedHeader.alg]).toEqual([
        name,
        "EdDSA",
      ]);
      expect([name, await libraryAccepts(token, other.publicKey)]).toEqual([name, false]);
    }
  });

  test("reads iat, nbf, exp, aud, iss and sub of a license", async () => {
    const chain = await createChain();
    const license = await signLicense(chain.license, chain.issuer.privateKey);
    const { payload, protectedHeader } = await jwtVerify(license, await libraryKey(chain.issuer.publicKey), {
      ...AT_NOW,
      audience: chain.license.aud,
      issuer: ISSUER_SUB,
    });
    const { iat, nbf, exp, aud, iss, sub } = chain.license;
    expect({
      iat: payload.iat,
      nbf: payload.nbf,
      exp: payload.exp,
      aud: payload.aud,
      iss: payload.iss,
      sub: payload.sub,
    }).toEqual({ iat, nbf, exp, aud, iss, sub });
    expect(protectedHeader.typ).toBe(LICENSE_TYP);
    expect(decodeProtectedHeader(license).kid).toBe(ISSUER_SUB);
  });

  test("accepts licenses that our verifier rejects, so it never verifies a license alone", async () => {
    const chain = await createChain();
    const attacker = await createChain();
    const certificate = await signCertificateOf(chain);
    const genuine = await signLicense(chain.license, chain.issuer.privateKey);
    const payload = payloadOf(genuine);
    const header = (typ: string) => JSON.stringify({ alg: "EdDSA", typ, kid: ISSUER_SUB });
    const exp = String(chain.license.exp);
    const cases: [string, string, string, Uint8Array, string][] = [
      [
        "leaf checked with the key of a certificate from another root",
        await signCertificateOf(attacker),
        await signLicense(attacker.license, attacker.issuer.privateKey),
        attacker.issuer.publicKey,
        "unknown_root",
      ],
      [
        "typ JWT",
        certificate,
        await signRawJws(header("JWT"), payload, chain.issuer.privateKey),
        chain.issuer.publicKey,
        "typ_mismatch",
      ],
      [
        "duplicate aud",
        certificate,
        await signRawJws(header(LICENSE_TYP), `{"aud":"prod_other",${payload.slice(1)}`, chain.issuer.privateKey),
        chain.issuer.publicKey,
        "malformed",
      ],
      [
        "fractional exp",
        certificate,
        await signRawJws(
          header(LICENSE_TYP),
          payload.replace(`"exp":${exp}`, `"exp":${exp}.5`),
          chain.issuer.privateKey,
        ),
        chain.issuer.publicKey,
        "malformed",
      ],
    ];
    for (const [name, caseCertificate, leaf, publicKey, code] of cases) {
      expect([name, await libraryAccepts(leaf, publicKey)]).toEqual([name, true]);
      expect([name, await bundleCode(chain, caseCertificate, leaf)]).toEqual([name, code]);
    }
  });

  test("accepts a small-order key with the universal signature where the runtime's Ed25519 does, and our verifier never does", async () => {
    const identity = new Uint8Array(32);
    identity[0] = 1;
    const universal = new Uint8Array(64);
    universal[0] = 1;
    const jwk = publicKeyToJwk(identity);
    const header = { alg: "EdDSA", typ: "activation-request+jwt", kid: await thumbprint(identity) };
    const payload = {
      jwk,
      aud: PRODUCT,
      nonce: "BpPBGb65FgFvwe0T6_LS4Q",
      iat: NOW,
      mod: "live",
      alc: "ePMyN9sDgBh3xf_pnjurIKBBnVOfIFucd3i462jWfqQ",
      epoch: 1,
    };
    const token = [header, payload].map((part) => encodeBase64url(utf8(JSON.stringify(part)))).join(".");
    const forged = `${token}.${encodeBase64url(universal)}`;
    const verifier = await codeOf(() =>
      verifyActivationRequest(forged, { product: PRODUCT, mode: "live", channel: "network", now: NOW }),
    );
    expect(verifier).toBe("bad_signature");
    const nodeMajor = Number(process.versions.node?.split(".")[0]);
    const runtimeAccepts = process.versions.bun !== undefined || nodeMajor < NODE_REJECTING_SMALL_ORDER;
    let libraryAccepts = true;
    try {
      await compactVerify(forged, await libraryKey(identity));
    } catch {
      libraryAccepts = false;
    }
    expect({ runtime: process.version, libraryAccepts }).toEqual({
      runtime: process.version,
      libraryAccepts: runtimeAccepts,
    });
  });
});
