import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { signerIdentity } from "@marquekey/installer";
import { basePath, executable, type Fixture, makeFixture } from "./release.fixtures.ts";

const SCRIPT = join(import.meta.dirname, "..", "sign-image.sh");
const REPOSITORY = "example-org/example-repo";
const IDENTITY = signerIdentity(REPOSITORY);
const WORKFLOWS = `https://github.com/${REPOSITORY}/.github/workflows`;
const EXACT = `${WORKFLOWS}/release.yml@refs/tags/v1.2.3`;
const REJECTED = [
  `${WORKFLOWS}/release.yml@refs/heads/main`,
  `${WORKFLOWS}/release.yml@refs/tags/v1.2.3-rc`,
  `${WORKFLOWS}/tests.yml@refs/tags/v1.2.3`,
];
const OTHER = REJECTED[0] ?? "";
const ISSUER = "https://token.actions.githubusercontent.com";
const SERVER = `ghcr.io/marquekey/server@sha256:${"a".repeat(64)}`;
const MIRROR = `ghcr.io/marquekey/server@sha256:${"a".repeat(64)}`;
const PLATFORMS = ["linux/amd64", "linux/arm64"];

const attestations = (platforms: string[], kind: "SBOM" | "Provenance") =>
  JSON.stringify(
    Object.fromEntries(
      platforms.map((platform) => [
        platform,
        kind === "SBOM"
          ? { SPDX: { spdxVersion: "SPDX-2.3", name: "sbom" } }
          : { SLSA: { buildDefinition: {}, runDetails: {} } },
      ]),
    ),
  );

let fixture: Fixture;

function world(options: { sbom?: string[]; provenance?: string[]; acceptsOther?: boolean } = {}) {
  writeFileSync(join(fixture.bin, "sbom.json"), attestations(options.sbom ?? PLATFORMS, "SBOM"));
  writeFileSync(join(fixture.bin, "provenance.json"), attestations(options.provenance ?? PLATFORMS, "Provenance"));
  if (options.acceptsOther) {
    writeFileSync(join(fixture.bin, "accepts-other"), "");
  }
}

beforeEach(() => {
  fixture = makeFixture();
  executable(
    fixture.bin,
    "docker",
    `case "$*" in
  *".SBOM"*) cat "${fixture.bin}/sbom.json" ;;
  *".Provenance"*) cat "${fixture.bin}/provenance.json" ;;
  *) exit 1 ;;
esac`,
  );
  executable(
    fixture.bin,
    "cosign",
    `for last; do :; done
echo "cosign $*" >> "${fixture.bin}/cosign.log"
case "$1" in
  sign) echo "$last" >> "${fixture.bin}/signed"; exit 0 ;;
  verify)
    grep -qxF "$last" "${fixture.bin}/signed" 2>/dev/null || exit 1
    case " $* " in
      *" --certificate-identity-regexp "*) exit 0 ;;
      *" --certificate-identity ${EXACT} "*) exit 0 ;;
      *) [ -f "${fixture.bin}/accepts-other" ] && exit 0; exit 1 ;;
    esac
    ;;
esac
exit 1`,
  );
});

afterEach(() => fixture.cleanup());

function sign(images = [SERVER, MIRROR], identity = IDENTITY, exact = EXACT) {
  const result = spawnSync(
    "bash",
    [
      SCRIPT,
      "--identity",
      identity,
      "--exact-identity",
      exact,
      "--issuer",
      ISSUER,
      ...REJECTED.flatMap((other) => ["--reject", other]),
      "--platforms",
      PLATFORMS.join(","),
      ...images,
    ],
    { encoding: "utf8", env: { PATH: [fixture.bin, ...(hasJq ? [dirname(JQ)] : []), basePath()].join(delimiter) } },
  );
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const calls = () => {
  const log = join(fixture.bin, "cosign.log");
  return existsSync(log) ? readFileSync(log, "utf8") : "";
};

const JQ = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim();
const hasJq = JQ !== "";

test.skipIf(!hasJq)(
  "an image and its mirror with SBOM and provenance are signed, accepted with the pinned identity and rejected with another",
  () => {
    world();
    const result = sign();
    expect(result.status).toBe(0);
    expect(result.output).toContain(
      `${SERVER} verifies with ${IDENTITY} and ${EXACT}, and is rejected with ${REJECTED.join(" ")}`,
    );
    expect(result.output).toContain(`${MIRROR} verifies with`);
    expect(calls()).toContain(`cosign sign --yes ${SERVER}`);
    expect(calls()).toContain(`cosign sign --yes ${MIRROR}`);
    for (const other of REJECTED) {
      expect(calls()).toContain(`--certificate-identity ${other} --certificate-oidc-issuer ${ISSUER} ${SERVER}`);
    }
    expect(calls()).toContain(`--certificate-identity ${EXACT} --certificate-oidc-issuer ${ISSUER} ${SERVER}`);
  },
);

test.skipIf(!hasJq)("an image without the SPDX SBOM of one platform is not signed", () => {
  world({ sbom: ["linux/amd64"] });
  const result = sign();
  expect(result.status).toBe(1);
  expect(result.output).toContain("has no SPDX SBOM for linux/arm64");
  expect(calls()).toBe("");
});

test.skipIf(!hasJq)("an image without provenance is not signed", () => {
  world({ provenance: [] });
  const result = sign();
  expect(result.status).toBe(1);
  expect(result.output).toContain("has no provenance for linux/amd64");
  expect(calls()).toBe("");
});

test.skipIf(!hasJq)("a signature that another workflow identity also accepts fails the release", () => {
  world({ acceptsOther: true });
  const result = sign();
  expect(result.status).toBe(1);
  expect(result.output).toContain(`verifies with the identity ${OTHER}: the signature does not pin the workflow`);
});

test("a reference by tag is refused before anything is signed", () => {
  world();
  const result = sign(["ghcr.io/marquekey/server:1.0.0"]);
  expect(result.status).toBe(1);
  expect(result.output).toContain("is not an image reference by digest");
  expect(calls()).toBe("");
});

test("the pinned identity of the installer refuses main and a pre-release tag, and a loose one is refused before signing", () => {
  world();
  const pinned = new RegExp(IDENTITY);
  expect(pinned.test(EXACT)).toBe(true);
  expect(REJECTED.filter((other) => pinned.test(other))).toEqual([]);
  const loose = sign([SERVER], `^${WORKFLOWS.replaceAll(".", "\\.")}/release\\.yml@refs/.*$`);
  expect(loose.status).toBe(1);
  expect(loose.output).toContain(`also accepts ${OTHER}`);
  expect(calls()).toBe("");
  const foreign = sign([SERVER], IDENTITY, `${WORKFLOWS}/release.yml@refs/heads/main`);
  expect(foreign.status).toBe(1);
  expect(foreign.output).toContain("does not match the pinned identity");
});
