import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { basePath, executable, type Fixture, makeFixture } from "./release.fixtures.ts";

const SCRIPT = join(import.meta.dirname, "..", "sign-blob.sh");
const IDENTITY = "https://github.com/example-org/example-repo/.github/workflows/cli-release.yml@refs/tags/cli/v1.2.3";
const ISSUER = "https://token.actions.githubusercontent.com";

let fixture: Fixture;

beforeEach(() => {
  fixture = makeFixture();
  executable(
    fixture.bin,
    "cosign",
    `echo "cosign $*" >> "${fixture.bin}/cosign.log"
case "$1" in
  sign-blob) exit 0 ;;
  verify-blob) case " $* " in *" --certificate-identity ${IDENTITY} "*) [ -f "${fixture.bin}/reject" ] && exit 1; exit 0 ;; esac; exit 1 ;;
esac
exit 1`,
  );
  writeFileSync(join(fixture.dir, "SHA256SUMS"), "abc  marquekey\n");
});

afterEach(() => fixture.cleanup());

function sign(...files: string[]) {
  const result = spawnSync("bash", [SCRIPT, "--identity", IDENTITY, "--issuer", ISSUER, ...files], {
    cwd: fixture.dir,
    encoding: "utf8",
    env: { PATH: `${fixture.bin}${delimiter}${basePath()}` },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("each file is signed and verified with the exact identity", () => {
  expect(sign("SHA256SUMS").status).toBe(0);
  const log = readFileSync(join(fixture.bin, "cosign.log"), "utf8");
  expect(log).toContain("cosign sign-blob --yes --bundle SHA256SUMS.sigstore.json SHA256SUMS");
  expect(log).toContain(`--certificate-identity ${IDENTITY} --certificate-oidc-issuer ${ISSUER} SHA256SUMS`);
  expect(log).not.toContain("regexp");
});

test("a signature that does not verify with the exact identity fails, and so does a missing file", () => {
  writeFileSync(join(fixture.bin, "reject"), "");
  const rejected = sign("SHA256SUMS");
  expect(rejected.status).toBe(1);
  expect(rejected.output).toContain(`SHA256SUMS does not verify with ${IDENTITY}`);
  const missing = sign("absent.txt");
  expect(missing.status).toBe(1);
  expect(missing.output).toContain("absent.txt does not exist");
});
