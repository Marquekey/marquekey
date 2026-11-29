import { describe, expect, test } from "bun:test";
import { type ArtifactManifestInput, signArtifactManifest } from "./artifact-manifest.ts";
import { formatBundle } from "./bundle.ts";
import type { CertificateClaims } from "./certificate.ts";
import { decodeBase64url, encodeBase64url, utf8 } from "./encoding.ts";
import { ARTIFACT_MANIFEST_TYP } from "./grammar.ts";
import { signCompactJws } from "./jws.ts";
import type { DocumentMemory } from "./state.ts";
import {
  bundleOf,
  type Chain,
  createChain,
  DAY,
  ISSUER_SUB,
  NOW,
  PRODUCT,
  signCertificateOf,
  signRevocationOf,
} from "./testing/documents.ts";
import { codeOf } from "./testing/helpers.ts";
import type { ArtifactManifestVerifierOptions } from "./verifier.ts";
import { verifyArtifactManifestBundle as verifyDevelopmentManifest } from "./verify.dev-root.ts";
import { verifyArtifactManifestBundle, verifyBundle } from "./verify.ts";

const SHA256 = "a".repeat(64);
const RELEASE = "art_01JC0Q2M4X8Z3D5F6G7H8J9K0M";
const PUB = NOW - DAY;
const CHANNEL_NAME = "stable/cli";

const MANIFEST: ArtifactManifestInput = {
  iss: ISSUER_SUB,
  aud: PRODUCT,
  mod: "live",
  sub: RELEASE,
  name: "cli",
  iat: NOW,
  exp: NOW + 30 * DAY,
  version: "2.4.0",
  channel: "stable",
  pub: PUB,
  files: [{ path: "acme-linux-amd64.tar.gz", platform: "linux-amd64", size: 18_311_221, sha256: SHA256 }],
};

type RawManifest = Record<string, unknown>;

interface BundleInput {
  manifest?: RawManifest;
  certificate?: Partial<CertificateClaims>;
  revocation?: string;
}

async function manifestChain(): Promise<Chain> {
  const chain = await createChain();
  chain.certificate.cap = ["license.issue", "artifact.sign"];
  return chain;
}

function signRawManifest(chain: Chain, manifest: RawManifest): Promise<string> {
  return signCompactJws(
    { typ: ARTIFACT_MANIFEST_TYP, kid: String(manifest.iss), payload: manifest },
    chain.issuer.privateKey,
  );
}

async function manifestBundleOf(chain: Chain, input: BundleInput = {}): Promise<string> {
  return formatBundle({
    leafTyp: ARTIFACT_MANIFEST_TYP,
    certificate: await signCertificateOf(chain, input.certificate),
    leaf: await signRawManifest(chain, { ...MANIFEST, ...input.manifest }),
    ...(input.revocation === undefined ? {} : { revocation: input.revocation }),
  });
}

function optionsOf(chain: Chain, extra: Partial<ArtifactManifestVerifierOptions> = {}) {
  return { ...chain.config, now: NOW, ...extra };
}

async function verifyCode(chain: Chain, input: BundleInput = {}, extra: Partial<ArtifactManifestVerifierOptions> = {}) {
  const bundle = await manifestBundleOf(chain, input);
  return codeOf(() => verifyArtifactManifestBundle(bundle, optionsOf(chain, extra)));
}

function memoryOf(overrides: Partial<DocumentMemory> = {}): DocumentMemory {
  return { maxIat: 0, maxIatBySub: {}, maxPubByChannelName: {}, ...overrides };
}

function filesOf(count: number) {
  return Array.from({ length: count }, (_, index) => ({ path: `bin/f${index}`, size: index, sha256: SHA256 }));
}

describe("artifact manifest as a leaf of mkb1 (F 4.13)", () => {
  test("a valid manifest returns its claims, the state and the memory to store on install", async () => {
    const chain = await manifestChain();
    const result = await verifyArtifactManifestBundle(await manifestBundleOf(chain), optionsOf(chain));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.manifest).toEqual({ ...MANIFEST, nbf: NOW });
    expect(result.manifest.files[0]?.platform).toBe("linux-amd64");
    expect(result.certificate).toEqual(chain.certificate);
    expect(result.graceUntil).toBe(MANIFEST.exp);
    expect(result.warnings).toEqual([]);
    expect(result.memory).toEqual({
      maxIat: NOW,
      maxSeenNow: NOW,
      maxIatBySub: { [RELEASE]: NOW },
      maxPubByChannelName: { [CHANNEL_NAME]: PUB },
    });
    expect(result.revocations).toEqual({});
  });

  test("a manifest with a byte altered after signing is bad_signature", async () => {
    const chain = await manifestChain();
    const bundle = await manifestBundleOf(chain);
    const [prefix = "", certificate = "", leaf = ""] = bundle.split("~");
    const [header = "", payload = "", signature = ""] = leaf.split(".");
    const altered = new TextDecoder().decode(decodeBase64url(payload)).replace(SHA256, `b${SHA256.slice(1)}`);
    const forged = [prefix, certificate, [header, encodeBase64url(utf8(altered)), signature].join(".")].join("~");
    expect(await codeOf(() => verifyArtifactManifestBundle(forged, optionsOf(chain)))).toBe("bad_signature");
  });

  test("a manifest of another product or another mode is rejected", async () => {
    const chain = await manifestChain();
    expect(await verifyCode(chain, { manifest: { aud: "prod_other" } })).toBe("wrong_audience");
    expect(await verifyCode(chain, {}, { product: "prod_other" })).toBe("wrong_audience");
    expect(await verifyCode(chain, { manifest: { mod: "test" } })).toBe("mode_mismatch");
    expect(await verifyCode(chain, { manifest: { iss: "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0N" } })).toBe("malformed");
  });

  test("an expired manifest is document_expired, is never installed and only raises the clock mark", async () => {
    const chain = await manifestChain();
    const bundle = await manifestBundleOf(chain);
    const stored = memoryOf({ maxIat: NOW - DAY });
    const expired = await verifyArtifactManifestBundle(bundle, optionsOf(chain, { now: MANIFEST.exp, memory: stored }));
    expect(expired.state).toEqual({ result: "expired", reason: "document_expired" });
    expect(expired.memory).toEqual({ ...stored, maxSeenNow: MANIFEST.exp });
    const lastSecond = await verifyArtifactManifestBundle(bundle, optionsOf(chain, { now: MANIFEST.exp - 1 }));
    expect(lastSecond.state).toEqual({ result: "valid" });
  });

  test("a manifest has no grace: a grace claim is ignored", async () => {
    const chain = await manifestChain();
    const withGrace = await manifestBundleOf(chain, { manifest: { grace: 30 * DAY } });
    const stored = memoryOf({ maxIat: NOW - DAY });
    const result = await verifyArtifactManifestBundle(
      withGrace,
      optionsOf(chain, { now: MANIFEST.exp, memory: stored }),
    );
    expect(result.state).toEqual({ result: "expired", reason: "document_expired" });
    expect(result.graceUntil).toBe(MANIFEST.exp);
    expect(result.memory).toEqual({ ...stored, maxSeenNow: MANIFEST.exp });
    expect(result.manifest).not.toHaveProperty("grace");
  });

  test("sub is a release id with the art_ prefix", async () => {
    const chain = await manifestChain();
    for (const sub of ["lic_01JC0Q2M4X8Z3D5F6G7H8J9K0M", "art_01JC0", "art_01jc0q2m4x8z3d5f6g7h8j9k0m", "release-1"]) {
      expect({ sub, code: await verifyCode(chain, { manifest: { sub } }) }).toEqual({ sub, code: "malformed" });
    }
  });

  test("files are at most 256", async () => {
    const chain = await manifestChain();
    expect(await verifyCode(chain, { manifest: { files: filesOf(256) } })).toBe("ok");
    expect(await verifyCode(chain, { manifest: { files: filesOf(257) } })).toBe("too_large");
    expect(await verifyCode(chain, { manifest: { files: [] } })).toBe("ok");
  });

  test("a path that leaves the directory or breaks the ASCII grammar is malformed", async () => {
    const chain = await manifestChain();
    const paths = [
      "../x",
      "a/../b",
      "..",
      ".",
      "./a",
      "a/.",
      "..\\x",
      "a\\b",
      "C:",
      "C:/x",
      "/abs",
      "a//b",
      "a/",
      "",
      "a b",
      "caf\u00e9",
      "a\u0000b",
      "%2e%2e/x",
      "~/x",
      "...",
      "a/.../b",
      "a.",
      "bin/app.",
      "a /b",
      "bin/app ",
      "CON",
      "con",
      "bin/Nul.txt",
      "aux.tar.gz",
      "PRN/x",
      "COM1",
      "com9.exe",
      "LPT1",
      "lpt9.log",
      `${"a/".repeat(512)}b`,
    ];
    for (const path of paths) {
      const code = await verifyCode(chain, { manifest: { files: [{ path, size: 1, sha256: SHA256 }] } });
      expect({ path, code }).toEqual({ path, code: "malformed" });
    }
    const allowed = ["a/...b/.c", "console", "com10", "lpt0", "conf.d/x", "aux1.txt", `${"a/".repeat(511)}bc`];
    for (const path of allowed) {
      const code = await verifyCode(chain, { manifest: { files: [{ path, size: 1, sha256: SHA256 }] } });
      expect({ path, code }).toEqual({ path, code: "ok" });
    }
  });

  test("paths are unique ignoring case", async () => {
    const chain = await manifestChain();
    const files = [
      { path: "bin/App", size: 1, sha256: SHA256 },
      { path: "bin/app", size: 2, sha256: SHA256 },
    ];
    expect(await verifyCode(chain, { manifest: { files } })).toBe("malformed");
  });

  test("sha256 is lowercase hex of 32 bytes and size a non-negative integer", async () => {
    const chain = await manifestChain();
    const file = { path: "a", size: 1, sha256: SHA256 };
    const cases = [
      { ...file, sha256: SHA256.toUpperCase() },
      { ...file, sha256: SHA256.slice(1) },
      { ...file, sha256: `${SHA256}0` },
      { ...file, sha256: `g${SHA256.slice(1)}` },
      { ...file, size: -1 },
      { ...file, size: 1.5 },
      { ...file, size: "1" },
      { path: "a", size: 1 },
      { path: "a", sha256: SHA256 },
      { size: 1, sha256: SHA256 },
      "a",
    ];
    for (const entry of cases) {
      expect({ entry, code: await verifyCode(chain, { manifest: { files: [entry] } }) }).toEqual({
        entry,
        code: "malformed",
      });
    }
  });

  test("required claims, slugs and the version are checked", async () => {
    const chain = await manifestChain();
    for (const claim of ["sub", "name", "iat", "exp", "version", "channel", "pub", "files"]) {
      const { [claim]: _removed, ...manifest } = MANIFEST as unknown as RawManifest;
      const bundle = formatBundle({
        leafTyp: ARTIFACT_MANIFEST_TYP,
        certificate: await signCertificateOf(chain),
        leaf: await signRawManifest(chain, manifest),
      });
      expect({ claim, code: await codeOf(() => verifyArtifactManifestBundle(bundle, optionsOf(chain))) }).toEqual({
        claim,
        code: "malformed",
      });
    }
    expect(await verifyCode(chain, { manifest: { name: "Cli" } })).toBe("malformed");
    expect(await verifyCode(chain, { manifest: { channel: "stable/beta" } })).toBe("malformed");
    expect(await verifyCode(chain, { manifest: { version: "" } })).toBe("malformed");
    expect(await verifyCode(chain, { manifest: { version: "2.4.0\n" } })).toBe("malformed");
    expect(await verifyCode(chain, { manifest: { version: "1".repeat(64) } })).toBe("ok");
    expect(await verifyCode(chain, { manifest: { version: "1".repeat(65) } })).toBe("too_large");
    expect(await verifyCode(chain, { manifest: { iat: MANIFEST.exp + 1 } })).toBe("malformed");
  });

  test("an issuer without artifact.sign is issuer_capability_missing; unknown capabilities are ignored", async () => {
    const chain = await manifestChain();
    expect(await verifyCode(chain, { certificate: { cap: ["license.issue"] } })).toBe("issuer_capability_missing");
    expect(await verifyCode(chain, { certificate: { cap: ["artifact.sign", "future.capability"] } })).toBe("ok");
  });

  test("a license bundle and a manifest bundle are never confused", async () => {
    const chain = await manifestChain();
    const manifestBundle = await manifestBundleOf(chain);
    const licenseBundle = await bundleOf(chain);
    expect(await codeOf(() => verifyBundle(manifestBundle, optionsOf(chain)))).toBe("typ_mismatch");
    expect(await codeOf(() => verifyArtifactManifestBundle(licenseBundle, optionsOf(chain)))).toBe("typ_mismatch");
  });

  test("dates follow the certificate: exp, mdl, nbf and a future iat", async () => {
    const chain = await manifestChain();
    const shortCertificate = { exp: NOW + 30 * DAY - 1 };
    expect(await verifyCode(chain, { certificate: shortCertificate })).toBe("issuer_ceiling_exceeded");
    expect(await verifyCode(chain, { certificate: { mdl: 30 * DAY - 1 } })).toBe("issuer_ceiling_exceeded");
    expect(await verifyCode(chain, { manifest: { nbf: NOW + 301 } })).toBe("not_yet_valid");
    expect(await verifyCode(chain, { manifest: { nbf: NOW + 300 } })).toBe("ok");
    expect(await verifyCode(chain, { manifest: { iat: NOW + 301 } })).toBe("not_yet_valid");
    const skewed = await manifestBundleOf(chain, { manifest: { iat: NOW + 600, nbf: NOW } });
    expect((await verifyArtifactManifestBundle(skewed, optionsOf(chain))).warnings).toEqual(["clock_skew"]);
  });

  test("a revoked issuer leaves the manifest expired whatever the stored memory says", async () => {
    const chain = await manifestChain();
    const revocation = await signRevocationOf(chain, { seq: 5, revoked: [{ kid: ISSUER_SUB, at: NOW }] });
    const stale = memoryOf({ maxPubByChannelName: { [CHANNEL_NAME]: PUB + 1 } });
    const bundle = await manifestBundleOf(chain, { revocation });
    const result = await verifyArtifactManifestBundle(bundle, optionsOf(chain, { memory: stale }));
    expect(result.state).toEqual({ result: "expired", reason: "issuer_revoked" });
    expect(result.memory).toEqual({ ...stale, maxSeenNow: NOW });
    expect(result.revocations[chain.root.kid]?.seq).toBe(5);
    const fromStatic = await verifyArtifactManifestBundle(
      await manifestBundleOf(chain),
      optionsOf(chain, { revokedIssuers: [ISSUER_SUB] }),
    );
    expect(fromStatic.state).toEqual({ result: "expired", reason: "issuer_revoked" });
  });
});

describe("rollback of manifests (F 4.13 and 5.2)", () => {
  test("a manifest with a pub lower than the stored one for its channel and name is stale_document", async () => {
    const chain = await manifestChain();
    const memory = memoryOf({ maxPubByChannelName: { [CHANNEL_NAME]: PUB + 1 } });
    expect(await verifyCode(chain, {}, { memory })).toBe("stale_document");
    expect(await verifyCode(chain, {}, { memory: memoryOf({ maxPubByChannelName: { [CHANNEL_NAME]: PUB } }) })).toBe(
      "ok",
    );
  });

  test("other channels and other artifacts of the same channel never block each other", async () => {
    const chain = await manifestChain();
    const memory = memoryOf({ maxPubByChannelName: { "beta/cli": PUB + DAY, "stable/server": PUB + DAY } });
    const result = await verifyArtifactManifestBundle(await manifestBundleOf(chain), optionsOf(chain, { memory }));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.memory.maxPubByChannelName).toEqual({ ...memory.maxPubByChannelName, [CHANNEL_NAME]: PUB });
  });

  test("a manifest with an iat lower than the stored one for its release is stale_document", async () => {
    const chain = await manifestChain();
    const memory = memoryOf({ maxIat: NOW + 1, maxIatBySub: { [RELEASE]: NOW + 1 } });
    expect(await verifyCode(chain, {}, { memory })).toBe("stale_document");
  });

  test("an old release signed again keeps its pub and never blocks a newer release", async () => {
    const chain = await manifestChain();
    const install = async (manifest: RawManifest, memory: DocumentMemory) =>
      (await verifyArtifactManifestBundle(await manifestBundleOf(chain, { manifest }), optionsOf(chain, { memory })))
        .memory;
    const afterOld = await install({}, memoryOf());
    const afterResigned = await install({ iat: NOW + 60 }, afterOld);
    expect(afterResigned.maxPubByChannelName).toEqual({ [CHANNEL_NAME]: PUB });
    expect(afterResigned.maxIatBySub).toEqual({ [RELEASE]: NOW + 60 });
    const newer = { sub: "art_01JC0Q2M4X8Z3D5F6G7H8J9K0N", pub: PUB + 60, iat: NOW + 30 };
    const afterNewer = await install(newer, afterResigned);
    expect(afterNewer.maxPubByChannelName).toEqual({ [CHANNEL_NAME]: PUB + 60 });
    expect(await verifyCode(chain, { manifest: { iat: NOW + 120 } }, { memory: afterNewer })).toBe("stale_document");
  });

  test("a stored memory with the wrong shape is invalid_config", async () => {
    const chain = await manifestChain();
    const broken = [
      { maxIat: 0, maxIatBySub: {}, maxPubByChannelName: [] },
      memoryOf({ maxPubByChannelName: { stable: 1 } }),
      memoryOf({ maxPubByChannelName: { "stable/cli/x": 1 } }),
      memoryOf({ maxPubByChannelName: { "Stable/cli": 1 } }),
      memoryOf({ maxPubByChannelName: { [CHANNEL_NAME]: -1 } }),
      memoryOf({ maxPubByChannelName: { [CHANNEL_NAME]: 1.5 } }),
    ];
    for (const memory of broken) {
      expect(await verifyCode(chain, {}, { memory: memory as DocumentMemory })).toBe("invalid_config");
    }
  });
});

describe("signing a manifest (F 4.13, 5.11)", () => {
  test("the signer never emits a manifest the verifier would reject for its shape", async () => {
    const chain = await manifestChain();
    const sign = (manifest: Partial<ArtifactManifestInput>) =>
      codeOf(() => signArtifactManifest({ ...MANIFEST, ...manifest }, chain.issuer.privateKey));
    expect(await sign({})).toBe("ok");
    expect(await sign({ files: filesOf(257) })).toBe("too_large");
    expect(await sign({ files: [{ path: "../x", size: 1, sha256: SHA256 }] })).toBe("malformed");
    expect(
      await sign({
        files: [
          { path: "A", size: 1, sha256: SHA256 },
          { path: "a", size: 1, sha256: SHA256 },
        ],
      }),
    ).toBe("malformed");
    expect(await sign({ name: "Cli" })).toBe("malformed");
    expect(await sign({ sub: "lic_01JC0Q2M4X8Z3D5F6G7H8J9K0M" })).toBe("malformed");
    expect(await sign({ files: [{ path: "bin/CON", size: 1, sha256: SHA256 }] })).toBe("malformed");
  });

  test("a signed manifest in a bundle verifies with the chain", async () => {
    const chain = await manifestChain();
    const bundle = formatBundle({
      leafTyp: ARTIFACT_MANIFEST_TYP,
      certificate: await signCertificateOf(chain),
      leaf: await signArtifactManifest(MANIFEST, chain.issuer.privateKey),
    });
    expect((await verifyArtifactManifestBundle(bundle, optionsOf(chain))).state).toEqual({ result: "valid" });
  });
});

describe("one SDK state shared by licenses and manifests (F 5.2)", () => {
  test("a license verification keeps the manifest memory it does not own", async () => {
    const chain = await manifestChain();
    const memory = memoryOf({ maxPubByChannelName: { [CHANNEL_NAME]: PUB } });
    const stored = (await verifyBundle(await bundleOf(chain), optionsOf(chain, { memory }))).memory;
    expect(stored).toEqual({
      maxIat: NOW,
      maxSeenNow: NOW,
      maxIatBySub: { [chain.license.sub]: NOW },
      maxPubByChannelName: { [CHANNEL_NAME]: PUB },
    });
  });

  test("a manifest verification accepts a memory produced by a license verification", async () => {
    const chain = await manifestChain();
    const fromLicense = (await verifyBundle(await bundleOf(chain), optionsOf(chain))).memory;
    expect(fromLicense).not.toHaveProperty("maxPubByChannelName");
    const result = await verifyArtifactManifestBundle(
      await manifestBundleOf(chain),
      optionsOf(chain, { memory: fromLicense }),
    );
    expect(result.state).toEqual({ result: "valid" });
    expect(result.memory).toEqual({
      maxIat: NOW,
      maxSeenNow: NOW,
      maxIatBySub: { [chain.license.sub]: NOW, [RELEASE]: NOW },
      maxPubByChannelName: { [CHANNEL_NAME]: PUB },
    });
  });
});

describe("development root for manifests (F 5.7)", () => {
  test("only the dev-root build accepts a manifest from the development root", async () => {
    const chain = await createChain("dev");
    chain.certificate.cap = ["artifact.sign"];
    const bundle = await manifestBundleOf(chain, { manifest: { mod: "dev", exp: NOW + 30 * DAY } });
    expect(await codeOf(() => verifyArtifactManifestBundle(bundle, optionsOf(chain)))).toBe("unknown_root");
    const result = await verifyDevelopmentManifest(bundle, optionsOf(chain));
    expect(result.state).toEqual({ result: "valid" });
    const tooLong = await manifestBundleOf(chain, { manifest: { mod: "dev", exp: NOW + 30 * DAY + 1 } });
    expect(await codeOf(() => verifyDevelopmentManifest(tooLong, optionsOf(chain)))).toBe("issuer_ceiling_exceeded");
  });

  test("the default build ignores devRoot with dev_root_ignored and still verifies with the normal roots", async () => {
    const chain = await manifestChain();
    const devRoot = (await createChain("dev")).config.devRoot;
    const result = await verifyArtifactManifestBundle(await manifestBundleOf(chain), optionsOf(chain, { devRoot }));
    expect(result.state).toEqual({ result: "valid" });
    expect(result.warnings).toEqual(["dev_root_ignored"]);
    const development = await verifyDevelopmentManifest(await manifestBundleOf(chain), optionsOf(chain, { devRoot }));
    expect(development.warnings).toEqual([]);
  });
});
