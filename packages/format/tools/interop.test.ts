import { describe, expect, test } from "bun:test";
import { compactVerify, decodeJwt, decodeProtectedHeader, importJWK } from "jose";
import { signArtifactManifest } from "../src/artifact-manifest.ts";
import { formatBundle } from "../src/bundle.ts";
import { LICENSE_TYP } from "../src/grammar.ts";
import { publicKeyToJwk } from "../src/keys.ts";
import { signLicense } from "../src/license.ts";
import { createActivationRequest } from "../src/requests.ts";
import { createChain, DAY, ISSUER_SUB, NOW, signCertificateOf, signRevocationOf } from "../src/testing/documents.ts";
import { generateKey } from "../src/testing/helpers.ts";
import { verifyBundle } from "../src/verify.ts";

async function libraryVerifies(token: string, publicKey: Uint8Array): Promise<boolean> {
  try {
    await compactVerify(token, await importJWK({ ...publicKeyToJwk(publicKey) }, "mldsa65-ed25519"));
    return true;
  } catch {
    return false;
  }
}

describe("a standard JWT library (jose)", () => {
  test("decodes the header and the claims of every document we sign, and never verifies one", async () => {
    const chain = await createChain();
    const certificate = await signCertificateOf(chain);
    const license = await signLicense(chain.license, chain.issuer.privateKey);
    const verified = await verifyBundle(formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf: license }), {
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
    for (const [name, token, publicKey] of documents) {
      expect([name, decodeProtectedHeader(token).alg]).toEqual([name, "mldsa65-ed25519"]);
      expect([name, typeof decodeJwt(token).aud]).toEqual([name, "string"]);
      expect([name, await libraryVerifies(token, publicKey)]).toEqual([name, false]);
    }
  });

  test("reads iat, nbf, exp, aud, iss and sub of a license", async () => {
    const chain = await createChain();
    const license = await signLicense(chain.license, chain.issuer.privateKey);
    const payload = decodeJwt(license);
    const { iat, nbf, exp, aud, iss, sub } = chain.license;
    expect({
      iat: payload.iat,
      nbf: payload.nbf,
      exp: payload.exp,
      aud: payload.aud,
      iss: payload.iss,
      sub: payload.sub,
    }).toEqual({ iat, nbf, exp, aud, iss, sub });
    expect(decodeProtectedHeader(license)).toEqual({ alg: "mldsa65-ed25519", typ: LICENSE_TYP, kid: ISSUER_SUB });
  });
});
