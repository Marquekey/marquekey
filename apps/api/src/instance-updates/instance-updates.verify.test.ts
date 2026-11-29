import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SIGNER_ISSUER, signerIdentity } from "@marquekey/contracts/release-manifest";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import { toTrustMaterial } from "@sigstore/verify";
import { TestSigstore } from "./instance-updates.test-sigstore.ts";
import { OFFICIAL_RELEASE_TRUST, verifyReleaseSignature } from "./instance-updates.verify.ts";

const REPOSITORY = "example-org/example.repo";
const ARTIFACT = '{"schema":1,"version":"1.2.3"}\n';
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
const directories: string[] = [];

afterAll(async () => {
  for (const directory of directories) {
    await rm(directory, { recursive: true, force: true });
  }
});

const sigstore = new TestSigstore();

test("the official trusted root of the image builds trust material that requires SCTs", () => {
  expect(() => toTrustMaterial(TrustedRoot.fromJSON(OFFICIAL_RELEASE_TRUST.trustedRoot))).not.toThrow();
  expect(OFFICIAL_RELEASE_TRUST.ctlogThreshold).toBe(1);
});

test("a bundle of the release workflow on a version tag verifies and gives its tag", () => {
  const bundle = sigstore.sign(ARTIFACT, { identity: signerIdentity(REPOSITORY, "v1.2.3") });
  expect(verifyReleaseSignature(sigstore.trust, bundle, Buffer.from(ARTIFACT), REPOSITORY)).toBe("v1.2.3");
});

test("another workflow, repository, tag form, issuer, root or body is refused", () => {
  const identities = [
    signerIdentity(REPOSITORY, "v1.2.3").replace("release.yml", "cli-release.yml"),
    signerIdentity("example-org/exampleXrepo", "v1.2.3"),
    signerIdentity(REPOSITORY, "cli/v1.2.3"),
    signerIdentity(REPOSITORY, "v1.2.3").replace("refs/tags/v1.2.3", "refs/heads/main"),
  ];
  for (const identity of identities) {
    const bundle = sigstore.sign(ARTIFACT, { identity });
    expect(() => verifyReleaseSignature(sigstore.trust, bundle, Buffer.from(ARTIFACT), REPOSITORY)).toThrow();
  }
  const good = sigstore.sign(ARTIFACT, { identity: signerIdentity(REPOSITORY, "v1.2.3") });
  const otherIssuer = sigstore.sign(ARTIFACT, {
    identity: signerIdentity(REPOSITORY, "v1.2.3"),
    issuer: "https://accounts.example.test",
  });
  expect(() => verifyReleaseSignature(sigstore.trust, otherIssuer, Buffer.from(ARTIFACT), REPOSITORY)).toThrow();
  expect(() => verifyReleaseSignature(new TestSigstore().trust, good, Buffer.from(ARTIFACT), REPOSITORY)).toThrow();
  expect(() => verifyReleaseSignature(sigstore.trust, good, Buffer.from(`${ARTIFACT} `), REPOSITORY)).toThrow();
  expect(() => verifyReleaseSignature(sigstore.trust, "{}", Buffer.from(ARTIFACT), REPOSITORY)).toThrow();
});

async function signedFolder() {
  const directory = await mkdtemp(join(tmpdir(), "marquekey-sigstore-"));
  directories.push(directory);
  await writeFile(join(directory, "manifest.json"), ARTIFACT);
  await writeFile(
    join(directory, "manifest.json.sigstore.json"),
    sigstore.sign(ARTIFACT, { identity: signerIdentity(REPOSITORY, "v1.2.3") }),
  );
  await writeFile(join(directory, "trusted_root.json"), JSON.stringify(sigstore.trust.trustedRoot));
  return directory;
}

test.skipIf(!hasDocker)(
  "cosign v2.6.1 and @sigstore/verify in the real Bun image of the server accept the same bundle",
  async () => {
    const directory = await signedFolder();
    const images = JSON.parse(await readFile(join(REPO_ROOT, "tools/install/images.json"), "utf8"));
    const cosign = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "-v",
        `${directory}:/sig:ro`,
        images.cosign,
        "verify-blob",
        "--bundle",
        "/sig/manifest.json.sigstore.json",
        "--trusted-root",
        "/sig/trusted_root.json",
        "--certificate-identity",
        signerIdentity(REPOSITORY, "v1.2.3"),
        "--certificate-oidc-issuer",
        SIGNER_ISSUER,
        "--insecure-ignore-sct",
        "/sig/manifest.json",
      ],
      { encoding: "utf8" },
    );
    expect(cosign.stderr).toContain("Verified OK");
    const dockerfile = await readFile(join(REPO_ROOT, "apps/api/Dockerfile"), "utf8");
    const bunImage = /^FROM (\S+)$/m.exec(dockerfile)?.[1] ?? "";
    await writeFile(
      join(directory, "check.ts"),
      [
        'import { readFileSync } from "node:fs";',
        'import { verifyReleaseSignature } from "/app/apps/api/src/instance-updates/instance-updates.verify.ts";',
        'const trustedRoot = JSON.parse(readFileSync("/sig/trusted_root.json", "utf8"));',
        `console.log(verifyReleaseSignature({ trustedRoot, ctlogThreshold: 0 }, readFileSync("/sig/manifest.json.sigstore.json", "utf8"), readFileSync("/sig/manifest.json"), "${REPOSITORY}"));`,
      ].join("\n"),
    );
    const bun = spawnSync(
      "docker",
      ["run", "--rm", "-v", `${REPO_ROOT}:/app:ro`, "-v", `${directory}:/sig:ro`, "-w", "/app/apps/api"].concat([
        bunImage,
        "bun",
        "/sig/check.ts",
      ]),
      { encoding: "utf8" },
    );
    expect(bunImage).toStartWith("docker.io/oven/bun:");
    expect(bun.stdout.trim()).toBe("v1.2.3");
  },
  300_000,
);
