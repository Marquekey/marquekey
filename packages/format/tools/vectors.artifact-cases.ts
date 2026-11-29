import { type ArtifactManifestInput, formatBundle, signArtifactManifest } from "../src/sign.ts";
import { bundleVector, DAY, errorVector, ISSUER_SUB, NOW, type VectorContext } from "./vectors.context.ts";
import { EMPTY_STATE, MANIFEST_TYP, OTHER_PRODUCT, PRODUCT, replaceOnce, type Vector } from "./vectors.model.ts";

export async function artifactVectors(context: VectorContext): Promise<Vector[]> {
  const { keys, input } = context;
  const manifest: ArtifactManifestInput = {
    iss: ISSUER_SUB,
    aud: PRODUCT,
    mod: "live",
    sub: "art_01JC0A2B3C4D5E6F7G8H9J0K1M",
    name: "cli",
    iat: NOW,
    nbf: NOW - 300,
    exp: NOW + 30 * DAY,
    version: "2.4.0",
    channel: "stable",
    pub: NOW - 3600,
    files: [{ path: "app-linux-amd64.tar.gz", size: 18_311_221, sha256: "ab".repeat(32) }],
  };
  const certificate = await context.signCertificateWith({ cap: ["artifact.sign"] });
  const bundleOf = (leaf: string) => formatBundle({ leafTyp: MANIFEST_TYP, certificate, leaf });
  const signed = (overrides: Partial<ArtifactManifestInput> = {}) =>
    signArtifactManifest({ ...manifest, ...overrides }, keys.issuer.privateKey);
  const raw = (overrides: Record<string, unknown>) => context.signRawLeaf(MANIFEST_TYP, { ...manifest, ...overrides });
  const manifestInput = (bundle: string, overrides = {}) =>
    input(bundle, { leafTyp: MANIFEST_TYP, instance: undefined, ...overrides });
  const error = (id: string, description: string, bundle: string, code: string, overrides = {}) =>
    errorVector(id, description, manifestInput(bundle, overrides), code);
  const valid = { result: "valid" as const, graceUntil: manifest.exp, warnings: [] };
  const filePath = (path: string) => [{ path, size: 1, sha256: "cd".repeat(32) }];
  const channelName = `${manifest.channel}/${manifest.name}`;
  const validBundle = bundleOf(await signed());
  const [header = "", payload = "", signature = ""] = (await signed()).split(".");
  const altered = Buffer.from(replaceOnce(Buffer.from(payload, "base64url").toString(), '"2.4.0"', '"2.4.1"')).toString(
    "base64url",
  );
  const newer = { sub: "art_01JC1A2B3C4D5E6F7G8H9J0K1M", pub: NOW - 60, iat: NOW - 120 };

  return [
    bundleVector(
      "artifacts/valid",
      "Manifest signed by an issuer with artifact.sign",
      manifestInput(validBundle),
      valid,
    ),
    bundleVector(
      "artifacts/no-nbf-no-grace",
      "Manifest without nbf: nbf is iat and there is no grace",
      manifestInput(bundleOf(await signed({ nbf: undefined }))),
      valid,
    ),
    bundleVector(
      "artifacts/expired-at-exp",
      "Manifest at exactly exp is expired with document_expired",
      manifestInput(validBundle, { now: manifest.exp }),
      { result: "expired", reason: "document_expired", graceUntil: manifest.exp, warnings: [] },
    ),
    bundleVector(
      "artifacts/grace-claim-ignored",
      "A grace claim in a manifest is ignored",
      manifestInput(bundleOf(await raw({ grace: 14 * DAY })), { now: manifest.exp + 1 }),
      { result: "expired", reason: "document_expired", graceUntil: manifest.exp, warnings: [] },
    ),
    error(
      "artifacts/byte-altered",
      "Manifest version changed after signing",
      bundleOf(`${header}.${altered}.${signature}`),
      "bad_signature",
    ),
    error("artifacts/other-product", "Verifier configured for another product", validBundle, "wrong_audience", {
      product: OTHER_PRODUCT,
    }),
    error(
      "artifacts/files-257",
      "Manifest with 257 files",
      bundleOf(await raw({ files: Array.from({ length: 257 }, (_, index) => filePath(`file-${index}.bin`)[0]) })),
      "too_large",
    ),
    error(
      "artifacts/path-parent",
      "File path that leaves the directory",
      bundleOf(await raw({ files: filePath("../etc/passwd") })),
      "malformed",
    ),
    error(
      "artifacts/path-backslash",
      "File path with ..\\",
      bundleOf(await raw({ files: filePath("..\\evil.exe") })),
      "malformed",
    ),
    error(
      "artifacts/path-drive",
      "File path with C:",
      bundleOf(await raw({ files: filePath("C:/evil.exe") })),
      "malformed",
    ),
    error(
      "artifacts/path-1025-bytes",
      "File path of 1025 bytes: malformed, not too_large",
      bundleOf(await raw({ files: filePath(`${"d/".repeat(512)}x`) })),
      "malformed",
    ),
    error(
      "artifacts/path-duplicate-case",
      "Two file paths equal ignoring case",
      bundleOf(await raw({ files: [...filePath("App.tar.gz"), ...filePath("app.tar.gz")] })),
      "malformed",
    ),
    error("artifacts/name-missing", "Manifest without name", bundleOf(await raw({ name: undefined })), "malformed"),
    error(
      "artifacts/name-invalid",
      "Manifest name outside the slug grammar",
      bundleOf(await raw({ name: "CLI" })),
      "malformed",
    ),
    bundleVector(
      "artifacts/other-name-same-channel",
      "A server release with a pub below the stored one of cli in the same channel installs: artifacts never block each other",
      manifestInput(bundleOf(await signed({ name: "server", sub: newer.sub })), {
        state: { ...EMPTY_STATE, maxPubByChannelName: { [channelName]: manifest.pub + DAY } },
      }),
      valid,
    ),
    error("artifacts/pub-missing", "Manifest without pub", bundleOf(await raw({ pub: undefined })), "malformed"),
    error(
      "artifacts/capability-missing",
      "Certificate without artifact.sign",
      formatBundle({ leafTyp: MANIFEST_TYP, certificate: context.signedCertificate, leaf: await signed() }),
      "issuer_capability_missing",
    ),
    error(
      "artifacts/pub-below-stored",
      "Manifest pub lower than the stored one for its channel and name",
      validBundle,
      "stale_document",
      {
        state: { ...EMPTY_STATE, maxPubByChannelName: { [channelName]: manifest.pub + 1 } },
      },
    ),
    bundleVector(
      "artifacts/old-release-resigned",
      "Old release signed again with the same pub and a newer iat is valid for its sub",
      manifestInput(validBundle, {
        state: {
          ...EMPTY_STATE,
          maxIat: NOW - DAY,
          maxIatBySub: { [manifest.sub]: NOW - DAY },
          maxPubByChannelName: { [channelName]: manifest.pub },
        },
      }),
      {
        ...valid,
        state: {
          ...EMPTY_STATE,
          maxIat: NOW,
          maxSeenNow: NOW,
          maxIatBySub: { [manifest.sub]: NOW },
          maxPubByChannelName: { [channelName]: manifest.pub },
        },
      },
    ),
    bundleVector(
      "artifacts/newer-release-after-resigned-old",
      "A newer release installs after the old one was signed again with a later iat",
      manifestInput(bundleOf(await signed(newer)), {
        state: {
          ...EMPTY_STATE,
          maxIat: NOW,
          maxIatBySub: { [manifest.sub]: NOW },
          maxPubByChannelName: { [channelName]: manifest.pub },
        },
      }),
      {
        ...valid,
        state: {
          ...EMPTY_STATE,
          maxIat: NOW,
          maxSeenNow: NOW,
          maxIatBySub: { [manifest.sub]: NOW, [newer.sub]: newer.iat },
          maxPubByChannelName: { [channelName]: newer.pub },
        },
      },
    ),
  ];
}
