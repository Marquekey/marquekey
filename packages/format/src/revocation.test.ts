import { describe, expect, test } from "bun:test";
import { REVOCATION_TYP } from "./grammar.ts";
import { signCompactJws } from "./jws.ts";
import { thumbprint } from "./keys.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { verifyRevocation } from "./revocation.ts";
import { type Chain, createChain, NOW, PRODUCT, signRevocationOf } from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";

const entries = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    kid: `iss_01JB7Q2M4X8Z3D5F6G7H${String(index).padStart(6, "0")}`,
    at: NOW - index,
  }));

function verifyWith(chain: Chain, token: string) {
  return verifyRevocation(token, { product: PRODUCT, roots: chain.config.roots });
}

function codeOfToken(chain: Chain, token: Promise<string>): Promise<string> {
  return codeOf(async () => verifyWith(chain, await token));
}

describe("revocation list (F 4.7 and 5.1 step 5)", () => {
  test("a list signed by a configured root verifies and returns its claims", async () => {
    const chain = await createChain();
    const revoked = [{ kid: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ", at: NOW - 60 }];
    const claims = await verifyWith(chain, await signRevocationOf(chain, { seq: 7, revoked }));
    expect(claims).toEqual({ iss: chain.root.kid, aud: PRODUCT, mod: "live", iat: NOW, seq: 7, revoked });
  });

  test("another root, another key, another product or another mode are rejected with their code", async () => {
    const chain = await createChain();
    const stranger = await generateKey();
    const strangerKid = await thumbprint(stranger.publicKey);
    expect(await codeOfToken(chain, signRevocationOf(chain, { iss: strangerKid }, stranger.privateKey))).toBe(
      "unknown_root",
    );
    expect(await codeOfToken(chain, signRevocationOf(chain, {}, stranger.privateKey))).toBe("bad_signature");
    expect(await codeOfToken(chain, signRevocationOf(chain, { aud: "prod_other" }))).toBe("wrong_audience");
    expect(await codeOfToken(chain, signRevocationOf(chain, { mod: "test" }))).toBe("mode_mismatch");
  });

  test("up to 500 entries with real ids fit in one JWS; 501 is too_large", async () => {
    const chain = await createChain();
    const token = await signRevocationOf(chain, { revoked: entries(FORMAT_LIMITS.revocationEntries) });
    expect(token.length).toBeLessThan(FORMAT_LIMITS.jwsBytes);
    expect((await verifyWith(chain, token)).revoked).toHaveLength(FORMAT_LIMITS.revocationEntries);
    const tooMany = signRevocationOf(chain, { revoked: entries(FORMAT_LIMITS.revocationEntries + 1) });
    expect(await codeOfToken(chain, tooMany)).toBe("too_large");
  });

  test("an entry kid is an issuer id (prefix and ULID) of at most 40 bytes", async () => {
    const chain = await createChain();
    const listOf = (kid: string) => signRevocationOf(chain, { revoked: [{ kid, at: 1 }] });
    expect(await codeOfToken(chain, listOf("iss_01JA0RV0K3D5F6G7H8J9K0MNPQ"))).toBe("ok");
    expect(await codeOfToken(chain, listOf("i".repeat(41)))).toBe("too_large");
    for (const kid of [
      "x:y.z",
      "i".repeat(40),
      "iss 1",
      "",
      "iss_01ja0rv0k3d5f6g7h8j9k0mnpq",
      "issuer_01JA0RV0K3D5F6G7H8J9K0MN",
    ]) {
      expect(await codeOfToken(chain, listOf(kid))).toBe("malformed");
    }
  });

  test("a configuration without valid roots or product is invalid_config", async () => {
    const chain = await createChain();
    const token = await signRevocationOf(chain);
    for (const config of [
      { product: PRODUCT, roots: [] },
      { product: PRODUCT, roots: "mk_pub_live_x" },
      { product: PRODUCT, roots: [42] },
      { product: "prod 1", roots: chain.config.roots },
    ]) {
      expect(
        await codeOf(() => verifyRevocation(token, config as unknown as { product: string; roots: string[] })),
      ).toBe("invalid_config");
    }
  });

  test("missing or mistyped claims and a kid other than iss are malformed", async () => {
    const chain = await createChain();
    const claims = { iss: chain.root.kid, aud: PRODUCT, mod: "live", iat: NOW, seq: 4, revoked: [] };
    const sign = (payload: Record<string, unknown>, kid = chain.root.kid) =>
      signCompactJws({ typ: REVOCATION_TYP, kid, payload }, chain.root.privateKey);
    expect(await codeOfToken(chain, sign(claims))).toBe("ok");
    for (const payload of [
      { ...claims, seq: undefined },
      { ...claims, seq: -1 },
      { ...claims, seq: 1.5 },
      { ...claims, iat: "now" },
      { ...claims, revoked: undefined },
      { ...claims, revoked: {} },
      { ...claims, revoked: [{ kid: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ" }] },
      { ...claims, revoked: [{ kid: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ", at: -1 }] },
      { ...claims, revoked: ["iss_1"] },
      { ...claims, mod: "prod" },
      { ...claims, iss: (await thumbprint((await generateKey()).publicKey)) as string },
    ]) {
      expect(await codeOfToken(chain, sign(payload))).toBe("malformed");
    }
    expect(
      await codeOfToken(
        chain,
        sign({ ...claims, extra: true, revoked: [{ kid: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ", at: 1, x: 1 }] }),
      ),
    ).toBe("ok");
  });

  test("a revocation token in another typ is typ_mismatch", async () => {
    const chain = await createChain();
    const token = signCompactJws(
      { typ: "license+jwt", kid: chain.root.kid, payload: { iss: chain.root.kid } },
      chain.root.privateKey,
    );
    expect(await codeOfToken(chain, token)).toBe("typ_mismatch");
  });
});

test("signRevocation re-reads its output and refuses an entry whose kid is not an IssuerId, like the Go signer", async () => {
  const chain = await createChain();
  expect(await codeOf(() => signRevocationOf(chain, { revoked: [{ kid: "issuer", at: NOW }] }))).toBe("malformed");
});
