import { describe, expect, test } from "bun:test";
import { formatBundle, parseBundle } from "./bundle.ts";
import { BRAND_TYP, ISSUER_TYP, LICENSE_TYP, REVOCATION_TYP } from "./grammar.ts";
import { signCompactJws } from "./jws.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { createChain, signCertificateOf, signLicenseOf, signRevocationOf } from "./testing/documents.ts";
import { codeOf, generateKey } from "./testing/helpers.ts";

async function partsOf() {
  const chain = await createChain();
  return {
    certificate: await signCertificateOf(chain),
    leaf: await signLicenseOf(chain),
    revocation: await signRevocationOf(chain),
  };
}

async function largestTokenOf(typ: string): Promise<string> {
  const { privateKey } = await generateKey();
  const sign = (pad: number) => signCompactJws({ typ, kid: "k", payload: { pad: "x".repeat(pad) } }, privateKey);
  const base = (await sign(0)).length;
  for (let pad = Math.ceil(((FORMAT_LIMITS.jwsBytes - base) * 3) / 4) + 2; ; pad--) {
    const token = await sign(pad).catch(() => undefined);
    if (token !== undefined) {
      return token;
    }
  }
}

function parseCode(text: string, leafTyp: Parameters<typeof parseBundle>[1] = LICENSE_TYP): Promise<string> {
  return codeOf(() => parseBundle(text, leafTyp));
}

describe("bundle mkb1 (F 4.6 and 5.1 steps 1 and 2)", () => {
  test("format and parse round trip with and without the revocation list", async () => {
    const { certificate, leaf, revocation } = await partsOf();
    const withList = formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf, revocation });
    expect(withList).toBe(`mkb1~${certificate}~${leaf}~${revocation}`);
    expect(parseBundle(withList, LICENSE_TYP)).toEqual({ leafTyp: LICENSE_TYP, certificate, leaf, revocation });
    const withoutList = formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf });
    expect(withoutList).toBe(`mkb1~${certificate}~${leaf}`);
    expect(parseBundle(withoutList, LICENSE_TYP)).toEqual({ leafTyp: LICENSE_TYP, certificate, leaf });
  });

  test("only space, tab, CR and LF are trimmed at both ends; another blank breaks the prefix or the characters", async () => {
    const { certificate, leaf } = await partsOf();
    const bundle = `mkb1~${certificate}~${leaf}`;
    expect(parseBundle(` \t\r\n${bundle}\n\r\t `, LICENSE_TYP).leaf).toBe(leaf);
    for (const blank of ["\u00a0", "\f", "\v", "\u2028", "\u0000"]) {
      expect(await parseCode(`${blank}${bundle}`)).toBe("unsupported_version");
      expect(await parseCode(`${bundle}${blank}`)).toBe("malformed");
    }
    expect(await parseCode(`mkb1~${certificate}\n~${leaf}`)).toBe("malformed");
    expect(await parseCode(`mkb1~${certificate} ~${leaf}`)).toBe("malformed");
    expect(await parseCode(`mkb1 ~${certificate}~${leaf}`)).toBe("unsupported_version");
  });

  test("an unknown or differently cased prefix is unsupported_version; a missing prefix is malformed", async () => {
    const { certificate, leaf } = await partsOf();
    for (const prefix of ["MKB1", "Mkb1", "mkb2", "mkb9", "mkb", "eyJhbGciOiJFZERTQSJ9"]) {
      expect(await parseCode(`${prefix}~${certificate}~${leaf}`)).toBe("unsupported_version");
    }
    expect(await parseCode(certificate)).toBe("unsupported_version");
    expect(await parseCode(`~${certificate}~${leaf}`)).toBe("malformed");
    expect(await parseCode("")).toBe("malformed");
    expect(await parseCode(" \n")).toBe("malformed");
    expect(await codeOf(() => parseBundle(42 as unknown as string, LICENSE_TYP))).toBe("malformed");
  });

  test("empty parts, a trailing tilde and a wrong number of parts are malformed", async () => {
    const { certificate, leaf, revocation } = await partsOf();
    for (const text of [
      "mkb1",
      "mkb1~",
      `mkb1~${certificate}`,
      `mkb1~${certificate}~`,
      `mkb1~${certificate}~${leaf}~`,
      `mkb1~${certificate}~~${leaf}`,
      `mkb1~~${certificate}~${leaf}`,
      `mkb1~${certificate}~${leaf}~${revocation}~${revocation}`,
      `mkb1~${certificate}~${leaf}~${revocation}~`,
    ]) {
      expect(await parseCode(text)).toBe("malformed");
    }
  });

  test("the bundle is at most 294928 bytes in UTF-8 after trimming, checked before the prefix, the characters and the parts", async () => {
    const part = "a".repeat(FORMAT_LIMITS.jwsBytes);
    const filler = (length: number) => `mkb1~${part}~${part}~${"a".repeat(length - 7 - 2 * part.length)}`;
    expect(filler(FORMAT_LIMITS.bundleBytes)).toHaveLength(FORMAT_LIMITS.bundleBytes);
    expect(await parseCode(filler(FORMAT_LIMITS.bundleBytes))).toBe("malformed");
    expect(await parseCode(`  ${filler(FORMAT_LIMITS.bundleBytes)}\n`)).toBe("malformed");
    expect(await parseCode(filler(FORMAT_LIMITS.bundleBytes + 1))).toBe("too_large");
    expect(await parseCode(`MKB1${filler(FORMAT_LIMITS.bundleBytes + 1).slice(4)}`)).toBe("too_large");
    expect(await parseCode(`mkb1~${part} ${part}~${"a".repeat(FORMAT_LIMITS.jwsBytes + 100)}`)).toBe("too_large");
    expect<number>(FORMAT_LIMITS.bundleBytes).toBe(3 * FORMAT_LIMITS.jwsBytes + 16);
    expect(await parseCode(`mkb1~${"\u00e9".repeat(FORMAT_LIMITS.bundleBytes / 2)}`)).toBe("too_large");
  });

  test("the typ is checked by position: certificate, the leaf the caller asked for, then the revocation list", async () => {
    const { certificate, leaf, revocation } = await partsOf();
    for (const text of [
      `mkb1~${leaf}~${certificate}`,
      `mkb1~${certificate}~${certificate}`,
      `mkb1~${certificate}~${revocation}`,
      `mkb1~${revocation}~${leaf}`,
      `mkb1~${certificate}~${leaf}~${leaf}`,
      `mkb1~${certificate}~${leaf}~${certificate}`,
    ]) {
      expect(await parseCode(text)).toBe("typ_mismatch");
    }
    expect(await parseCode(`mkb1~${certificate}~${leaf}`, BRAND_TYP)).toBe("typ_mismatch");
  });

  test("a third part with a broken envelope is kept for verify to ignore; the certificate and leaf envelopes are not", async () => {
    const { certificate, leaf } = await partsOf();
    expect(parseBundle(`mkb1~${certificate}~${leaf}~abc`, LICENSE_TYP).revocation).toBe("abc");
    expect(await parseCode(`mkb1~abc~${leaf}`)).toBe("malformed");
    expect(await parseCode(`mkb1~${certificate}~abc`)).toBe("malformed");
  });

  test("formatBundle refuses parts out of position and broken parts, and three parts at the JWS limit fit (PQ test 27)", async () => {
    const { certificate, leaf } = await partsOf();
    const format = (parts: Partial<Parameters<typeof formatBundle>[0]>) =>
      codeOf(() => formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf, ...parts }));
    expect(await format({ certificate: leaf, leaf: certificate })).toBe("typ_mismatch");
    expect(await format({ revocation: leaf })).toBe("typ_mismatch");
    expect(await format({ revocation: "abc" })).toBe("malformed");
    expect(await format({ leaf: `${leaf}~` })).toBe("malformed");
    expect(await format({ leafTyp: BRAND_TYP })).toBe("typ_mismatch");
    const largest = {
      leafTyp: LICENSE_TYP,
      certificate: await largestTokenOf(ISSUER_TYP),
      leaf: await largestTokenOf(LICENSE_TYP),
      revocation: await largestTokenOf(REVOCATION_TYP),
    } as const;
    expect(largest.certificate.length).toBeGreaterThan(FORMAT_LIMITS.jwsBytes - 4);
    const bundle = formatBundle(largest);
    expect(bundle.length).toBeLessThanOrEqual(FORMAT_LIMITS.bundleBytes);
    expect(parseBundle(bundle, LICENSE_TYP)).toEqual(largest);
  });
});
