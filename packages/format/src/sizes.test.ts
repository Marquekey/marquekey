import { describe, expect, test } from "bun:test";
import { formatBundle } from "./bundle.ts";
import { CAPABILITIES_MAX, CUSTOMER_NAME_MAX_BYTES, ISSUER_NAME_MAX_BYTES, LICENSE_TYP } from "./grammar.ts";
import { FORMAT_LIMITS } from "./limits.ts";
import { createChain, NOW, signCertificateOf, signLicenseOf, signRevocationOf } from "./testing/documents.ts";
import { verifyBundle } from "./verify.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function featureAt(index: number): string {
  return `f${String(index).padStart(3, "0")}`.padEnd(FORMAT_LIMITS.keyBytes, "x");
}

function idAt(prefix: string): string {
  return prefix.padEnd(FORMAT_LIMITS.keyBytes, "0");
}

function issuerIdAt(index: number): string {
  let suffix = "";
  for (let rest = index, digit = 0; digit < 25; digit++, rest = Math.floor(rest / 32)) {
    suffix = `${CROCKFORD[rest % 32]}${suffix}`;
  }
  return `rev_0${suffix}`;
}

function metaAtLimit(): Record<string, string> {
  const meta = { note: "" };
  meta.note = "m".repeat(FORMAT_LIMITS.metaBytes - JSON.stringify(meta).length);
  expect(JSON.stringify(meta).length).toBe(FORMAT_LIMITS.metaBytes);
  return meta;
}

const FEATURES = Array.from({ length: FORMAT_LIMITS.features }, (_, index) => featureAt(index));
const LIMITS = Object.fromEntries(
  Array.from({ length: FORMAT_LIMITS.limits }, (_, index) => [featureAt(index), Number.MAX_SAFE_INTEGER]),
);
const CAPABILITIES = [
  "license.issue",
  "brand.sign",
  "report.sign",
  "artifact.sign",
  ...Array.from({ length: CAPABILITIES_MAX - 4 }, (_, index) => featureAt(index)),
];

describe("documents with every field at its limit (PQ test 27)", () => {
  test("a certificate and a license at their limits fit in a 96 KiB JWS, and three parts at their limits fit in the bundle and verify", async () => {
    const chain = await createChain();
    const certificate = await signCertificateOf(chain, {
      cap: CAPABILITIES,
      features: FEATURES,
      limits: LIMITS,
      name: "n".repeat(ISSUER_NAME_MAX_BYTES),
    });
    const leaf = await signLicenseOf(chain, {
      sub: idAt("lic_"),
      jti: idAt("doc_"),
      plan: idAt("plan_"),
      cus: idAt("cus_"),
      cus_name: "c".repeat(CUSTOMER_NAME_MAX_BYTES),
      features: FEATURES,
      limits: LIMITS,
      meta: metaAtLimit(),
      msv: Number.MAX_SAFE_INTEGER,
    });
    const revocation = await signRevocationOf(chain, {
      revoked: Array.from({ length: FORMAT_LIMITS.revocationEntries }, (_, index) => ({
        kid: issuerIdAt(index),
        at: NOW,
      })),
    });
    for (const token of [certificate, leaf, revocation]) {
      expect(token.length).toBeLessThanOrEqual(FORMAT_LIMITS.jwsBytes);
    }
    const bundle = formatBundle({ leafTyp: LICENSE_TYP, certificate, leaf, revocation });
    expect(bundle.length).toBeLessThanOrEqual(FORMAT_LIMITS.bundleBytes);
    const verified = await verifyBundle(bundle, { ...chain.config, now: NOW });
    expect(verified.state.result).toBe("valid");
    expect(verified.license.features).toHaveLength(FORMAT_LIMITS.features);
  });
});
