import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeBase64url, utf8 } from "../src/encoding.ts";
import { BUNDLE_PREFIX, BUNDLE_SEPARATOR } from "../src/grammar.ts";
import { signCompactJws } from "../src/jws.ts";
import {
  type CertificateClaims,
  type DocumentMode,
  encodePublicKey,
  formatBundle,
  publicKeyToJwk,
  type SigningKey,
  signCertificate,
  signRevocation,
  thumbprint,
} from "../src/sign.ts";
import { DAY, NOW } from "../src/testing/documents.ts";
import { alterSignature } from "./vectors.context.ts";
import { compareText, hexOf } from "./vectors.keys.ts";
import { concatBytes, deterministicSigner, signingKeyOf } from "./vectors.signer.ts";

export const BRAND_VECTORS_DIR = join(import.meta.dirname, "../vectors/brand");
export const BRAND_SEED_PREFIX = "marquekey-vectors/brand/";

const BRAND_TYP = "brand+jwt";
const PRODUCT = "prod_brand_vectors";
const OTHER_PRODUCT = "prod_brand_vectors_other";
const DISTRIBUTION_SUB = "iss_01JC4B8T2Q6V9W3X5Y7Z1A2B3C";
const LICENSE_ISSUER_SUB = "iss_01JC4B8T2Q6V9W3X5Y7Z1A2B3D";
const UNRELATED_SUB = "iss_01JC4B8T2Q6V9W3X5Y7Z1A2B3E";
const BRAND_SUB = "dbr_01JC4C1H7M3N8P4R6S0T2V5W9X";
const CERTIFICATE_LIFETIME = 3 * 365 * DAY;

const KEY_MODES = {
  "root-live": "live",
  "root-live-second": "live",
  "root-live-other": "live",
  "root-test": "test",
  "issuer-live": undefined,
  "issuer-test": undefined,
  "issuer-license": undefined,
} as const satisfies Record<string, DocumentMode | undefined>;

type BrandKeyName = keyof typeof KEY_MODES;

interface BrandKey {
  name: BrandKeyName;
  seed: Uint8Array;
  privateKey: SigningKey;
  publicKey: Uint8Array;
  kid: string;
  encoded?: string;
}

type BrandKeys = Record<BrandKeyName, BrandKey>;

export type VerifierExpected =
  | { result: "valid"; warnings: string[] }
  | { result: "expired"; reason: string; warnings: string[] }
  | { result: "error"; code: string };

export type SdkExpected =
  | { result: "valid"; sub: string; ver: number; brand: Record<string, unknown>; assets: number }
  | { result: "error"; code: string; cause?: string };

export interface BrandVector {
  id: string;
  description: string;
  input: {
    bundle: string;
    product: string;
    roots: string[];
    now: number;
    revokedIssuers: string[];
    revocations: Record<string, { seq: number; token: string }>;
    assets: Record<string, string>;
  };
  expected: { verifier: VerifierExpected; sdk: SdkExpected };
}

async function deriveKey(name: BrandKeyName): Promise<BrandKey> {
  const half = async (part: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(`${BRAND_SEED_PREFIX}${name}/${part}`)));
  const seed = concatBytes(await half("mldsa65"), await half("ed25519"));
  const signer = deterministicSigner(seed);
  const privateKey = signingKeyOf(signer);
  const publicKey = signer.publicKey;
  const mode: DocumentMode | undefined = KEY_MODES[name];
  const encoded = mode === undefined ? {} : { encoded: encodePublicKey(mode, publicKey) };
  return { name, seed, privateKey, publicKey, kid: await thumbprint(publicKey), ...encoded };
}

async function deriveKeys(): Promise<BrandKeys> {
  const names = Object.keys(KEY_MODES) as BrandKeyName[];
  const keys = await Promise.all(names.map(deriveKey));
  return Object.fromEntries(keys.map((key) => [key.name, key])) as BrandKeys;
}

function bytesOf(label: string): Uint8Array {
  return utf8(`brand vector asset: ${label}`);
}

async function sha256Of(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return hexOf(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function bundleOf(certificate: string, leaf: string, revocation?: string): string {
  return formatBundle({
    leafTyp: BRAND_TYP,
    certificate,
    leaf,
    ...(revocation === undefined ? {} : { revocation }),
  });
}

async function createContext(keys: BrandKeys) {
  const logo = bytesOf("logo");
  const favicon = bytesOf("favicon");
  const signedAssets = [
    { kind: "logo", path: "logo.png", sha256: await sha256Of(new Uint8Array(logo)) },
    { kind: "favicon", path: "favicon.ico", sha256: await sha256Of(new Uint8Array(favicon)) },
  ];
  const assetBytes = { "logo.png": logo, "favicon.ico": favicon };
  const brand = { name: "Reseller One", ratio: 1.5, theme: { primary: "#1d4ed8" } };
  const certificateClaims = (root: BrandKey, overrides: Partial<CertificateClaims> = {}): CertificateClaims => ({
    iss: root.kid,
    sub: DISTRIBUTION_SUB,
    aud: PRODUCT,
    mod: "live",
    cnf: { jwk: publicKeyToJwk(keys["issuer-live"].publicKey) },
    iat: NOW - 10 * DAY,
    nbf: NOW - 11 * DAY,
    exp: NOW + CERTIFICATE_LIFETIME,
    grace: 0,
    cap: ["brand.sign"],
    features: [],
    limits: {},
    mdl: CERTIFICATE_LIFETIME + 10 * DAY,
    mac: 1,
    ...overrides,
  });
  const certificate = (root: BrandKey, overrides: Partial<CertificateClaims> = {}) =>
    signCertificate(certificateClaims(root, overrides), root.privateKey);
  const leaf = (overrides: Record<string, unknown> = {}, signer = keys["issuer-live"], typ = BRAND_TYP) => {
    const payload = {
      iss: DISTRIBUTION_SUB,
      aud: PRODUCT,
      mod: "live",
      sub: BRAND_SUB,
      ver: 3,
      iat: NOW - DAY,
      nbf: NOW - 2 * DAY,
      exp: NOW + 365 * DAY,
      brand,
      assets: signedAssets,
      ...overrides,
    };
    return signCompactJws({ typ, kid: String(payload.iss), payload }, signer.privateKey);
  };
  const revocation = (root: BrandKey, seq: number, revoked: string[], mod: DocumentMode = "live") =>
    signRevocation(
      {
        iss: root.kid,
        aud: PRODUCT,
        mod,
        iat: NOW - DAY,
        seq,
        revoked: revoked.map((kid) => ({ kid, at: NOW - DAY })),
      },
      root.privateKey,
    );
  return { assetBytes, brand, certificate, certificateClaims, leaf, revocation, signedAssets };
}

function encodedAssets(assets: Record<string, Uint8Array>): Record<string, string> {
  return Object.fromEntries(Object.entries(assets).map(([path, bytes]) => [path, encodeBase64url(bytes)]));
}

async function buildBrandVectors(keys: BrandKeys): Promise<BrandVector[]> {
  const context = await createContext(keys);
  const { assetBytes, brand, certificate, certificateClaims, leaf, revocation, signedAssets } = context;
  const root = keys["root-live"];
  const second = keys["root-live-second"];
  const other = keys["root-live-other"];
  const rootKey = root.encoded ?? "";
  const secondKey = second.encoded ?? "";
  const testKey = keys["root-test"].encoded ?? "";
  const goodCertificate = await certificate(root);
  const goodLeaf = await leaf();
  const good = bundleOf(goodCertificate, goodLeaf);
  const validSdk = (assets = signedAssets.length, ver = 3, sub = BRAND_SUB): SdkExpected => ({
    result: "valid",
    sub,
    ver,
    brand,
    assets,
  });
  const valid = (warnings: string[] = []) => ({
    verifier: { result: "valid", warnings } as VerifierExpected,
    sdk: validSdk(),
  });
  const verifierError = (code: string, sdk: SdkExpected) => ({
    verifier: { result: "error", code } as VerifierExpected,
    sdk,
  });
  const invalidDocument = (code: string) =>
    verifierError(code, { result: "error", code: "invalid_document", cause: code });
  const expired = (reason: string, code: string) => ({
    verifier: { result: "expired", reason, warnings: [] } as VerifierExpected,
    sdk: { result: "error", code } as SdkExpected,
  });
  const assetFailure = {
    verifier: { result: "valid", warnings: [] } as VerifierExpected,
    sdk: { result: "error", code: "artifact_integrity_failed" } as SdkExpected,
  };
  const vector = (
    id: string,
    description: string,
    bundle: string,
    expected: BrandVector["expected"],
    overrides: Partial<BrandVector["input"]> = {},
  ): BrandVector => ({
    id,
    description,
    input: {
      bundle,
      product: PRODUCT,
      roots: [rootKey],
      now: NOW,
      revokedIssuers: [],
      revocations: {},
      assets: encodedAssets(assetBytes),
      ...overrides,
    },
    expected,
  });
  const malformedLeaf = async (overrides: Record<string, unknown>) => bundleOf(goodCertificate, await leaf(overrides));
  const revokedExpected = expired("issuer_revoked", "revoked_issuer");
  const forgedCertificate = await signCertificate(certificateClaims(root), other.privateKey);
  const testCertificate = await certificate(keys["root-test"], {
    mod: "test",
    cnf: { jwk: publicKeyToJwk(keys["issuer-test"].publicKey) },
  });
  const licenseIssuer = {
    sub: LICENSE_ISSUER_SUB,
    cap: ["license.issue"],
    cnf: { jwk: publicKeyToJwk(keys["issuer-license"].publicKey) },
  };
  const secondList = await revocation(second, 4, [UNRELATED_SUB]);
  const leafExp = NOW + 365 * DAY;
  const wrongLeafBundle = [BUNDLE_PREFIX, goodCertificate, await leaf({}, keys["issuer-live"], "license+jwt")].join(
    BUNDLE_SEPARATOR,
  );
  const tamperedList = alterSignature(await revocation(root, 2, [DISTRIBUTION_SUB]));

  return [
    vector("valid", "A brand signed by the distribution issuer, with its two assets", good, valid()),
    vector("valid-last-second", "The last second before exp", good, valid(), { now: leafExp - 1 }),
    vector(
      "valid-no-assets",
      "A brand without assets needs an empty asset map",
      await malformedLeaf({ assets: [] }),
      { verifier: { result: "valid", warnings: [] }, sdk: validSdk(0) },
      { assets: {} },
    ),
    vector(
      "valid-test-mode",
      "The same chain in test mode, with keys of its own",
      bundleOf(testCertificate, await leaf({ mod: "test" }, keys["issuer-test"])),
      valid(),
      { roots: [testKey] },
    ),
    vector(
      "valid-second-root",
      "publicKey is a list: the certificate chains to the second root",
      bundleOf(await certificate(second), goodLeaf),
      valid(),
      { roots: [rootKey, secondKey], revocations: { [second.kid]: { seq: 4, token: secondList } } },
    ),
    vector("asset-altered", "A byte of a signed asset changed", good, assetFailure, {
      assets: encodedAssets({ ...assetBytes, "logo.png": bytesOf("logo altered") }),
    }),
    vector("asset-missing", "A signed asset is not passed", good, assetFailure, {
      assets: encodedAssets({ "logo.png": assetBytes["logo.png"] }),
    }),
    vector("asset-unsigned", "An asset the brand does not sign is passed", good, assetFailure, {
      assets: encodedAssets({ ...assetBytes, "extra.png": bytesOf("extra") }),
    }),
    vector(
      "issuer-without-brand-sign",
      "A correctly signed leaf from a certificate that only has license.issue",
      bundleOf(await certificate(root, licenseIssuer), await leaf({ iss: LICENSE_ISSUER_SUB }, keys["issuer-license"])),
      invalidDocument("issuer_capability_missing"),
    ),
    vector(
      "expired",
      "now is exactly exp and the certificate is still valid",
      good,
      expired("document_expired", "license_expired"),
      {
        now: leafExp,
      },
    ),
    vector(
      "issuer-expired",
      "The certificate ended; the issuer expiry wins over the leaf expiry",
      good,
      expired("issuer_expired", "license_expired"),
      { now: NOW + CERTIFICATE_LIFETIME },
    ),
    vector(
      "other-root",
      "A complete chain under a root the app does not trust",
      bundleOf(await certificate(other), goodLeaf),
      invalidDocument("unknown_root"),
    ),
    vector(
      "forged-root",
      "A certificate that names the trusted root and is signed by another key",
      bundleOf(forgedCertificate, goodLeaf),
      invalidDocument("bad_signature"),
    ),
    vector("revoked-stored", "The stored list of the root names the distribution issuer", good, revokedExpected, {
      revocations: { [root.kid]: { seq: 2, token: await revocation(root, 2, [DISTRIBUTION_SUB]) } },
    }),
    vector("revoked-static", "revokedIssuers names the distribution issuer", good, revokedExpected, {
      revokedIssuers: [DISTRIBUTION_SUB],
    }),
    vector(
      "revoked-in-bundle",
      "The third part of the bundle is newer than the stored list and names the issuer",
      bundleOf(goodCertificate, goodLeaf, await revocation(root, 3, [DISTRIBUTION_SUB])),
      revokedExpected,
      { revocations: { [root.kid]: { seq: 2, token: await revocation(root, 2, []) } } },
    ),
    vector(
      "revocation-older-loses",
      "An older list in the bundle does not beat the newest stored list",
      bundleOf(goodCertificate, goodLeaf, await revocation(root, 1, [DISTRIBUTION_SUB])),
      valid(),
      { revocations: { [root.kid]: { seq: 2, token: await revocation(root, 2, []) } } },
    ),
    vector("revocation-untrusted-root", "A stored list of a root outside publicKey never applies", good, valid(), {
      revocations: { [other.kid]: { seq: 9, token: await revocation(other, 9, [DISTRIBUTION_SUB]) } },
    }),
    vector(
      "revocation-second-trusted-root",
      "Per root the newest list, and the revoked set is their union (F 5.2, step 5)",
      good,
      revokedExpected,
      {
        roots: [rootKey, secondKey],
        revocations: { [second.kid]: { seq: 5, token: await revocation(second, 5, [DISTRIBUTION_SUB]) } },
      },
    ),
    vector(
      "revocation-tampered",
      "A stored list with a broken signature is ignored with a warning",
      good,
      valid(["revocation_ignored"]),
      {
        revocations: { [root.kid]: { seq: 2, token: tamperedList } },
      },
    ),
    vector(
      "wrong-audience",
      "The bundle belongs to another product",
      good,
      verifierError("wrong_audience", { result: "error", code: "unknown_product" }),
      { product: OTHER_PRODUCT },
    ),
    vector(
      "mode-mismatch",
      "A live bundle in an app with the test root",
      good,
      verifierError("mode_mismatch", { result: "error", code: "mode_mismatch" }),
      { roots: [testKey] },
    ),
    vector(
      "not-yet-valid",
      "nbf is beyond the clock tolerance",
      await malformedLeaf({ iat: NOW + DAY, nbf: NOW + DAY }),
      verifierError("not_yet_valid", { result: "error", code: "not_yet_valid" }),
    ),
    vector(
      "exp-after-certificate",
      "exp beyond the certificate is rejected",
      await malformedLeaf({ exp: NOW + CERTIFICATE_LIFETIME + 1 }),
      invalidDocument("issuer_ceiling_exceeded"),
    ),
    vector(
      "leaf-altered",
      "The leaf signature changed",
      bundleOf(goodCertificate, alterSignature(goodLeaf)),
      invalidDocument("bad_signature"),
    ),
    vector("leaf-other-typ", "A license+jwt in the leaf position", wrongLeafBundle, invalidDocument("typ_mismatch")),
    vector("ver-zero", "ver starts at 1", await malformedLeaf({ ver: 0 }), invalidDocument("malformed")),
    vector(
      "brand-not-object",
      "brand must be an object",
      await malformedLeaf({ brand: [] }),
      invalidDocument("malformed"),
    ),
    vector(
      "asset-path-parent",
      "An asset path with ..",
      await malformedLeaf({ assets: [{ kind: "logo", path: "../logo.png", sha256: signedAssets[0]?.sha256 }] }),
      invalidDocument("malformed"),
    ),
    vector(
      "asset-duplicate-path",
      "Two assets whose paths differ only in case",
      await malformedLeaf({
        assets: [
          { kind: "logo", path: "logo.png", sha256: signedAssets[0]?.sha256 },
          { kind: "logo", path: "LOGO.png", sha256: signedAssets[0]?.sha256 },
        ],
      }),
      invalidDocument("malformed"),
    ),
    vector(
      "asset-sha256-uppercase",
      "sha256 is lowercase hex",
      await malformedLeaf({
        assets: [{ kind: "logo", path: "logo.png", sha256: signedAssets[0]?.sha256.toUpperCase() }],
      }),
      invalidDocument("malformed"),
    ),
  ];
}

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function generateBrandVectors(): Promise<Map<string, string>> {
  const keys = await deriveKeys();
  const vectors = (await buildBrandVectors(keys)).sort((a, b) => compareText(a.id, b.id));
  const files = new Map<string, string>();
  for (const vector of vectors) {
    files.set(`${vector.id}.json`, serialize(vector));
  }
  const entries = vectors.map(({ id, expected }) => ({ id, file: `${id}.json`, expected }));
  files.set("index.json", serialize({ version: "brand-v1", vectors: entries }));
  const described = Object.values(keys)
    .sort((a, b) => compareText(a.name, b.name))
    .map((key) => ({
      name: key.name,
      seed: hexOf(key.seed),
      pub: publicKeyToJwk(key.publicKey).pub,
      kid: key.kid,
      ...(key.encoded === undefined ? {} : { publicKey: key.encoded }),
    }));
  files.set(
    "keys.json",
    serialize({
      seed: `SHA-256("${BRAND_SEED_PREFIX}" + name + "/mldsa65") || SHA-256("${BRAND_SEED_PREFIX}" + name + "/ed25519")`,
      keys: described,
    }),
  );
  return files;
}

export async function writeBrandVectors(directory: string): Promise<void> {
  const files = await generateBrandVectors();
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  for (const [file, content] of files) {
    await writeFile(join(directory, file), content);
  }
}

if (import.meta.main) {
  await writeBrandVectors(BRAND_VECTORS_DIR);
  console.log(`brand vectors: wrote ${BRAND_VECTORS_DIR}`);
}
