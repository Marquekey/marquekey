import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { basePath, executable, type Fixture, makeFixture } from "./release.fixtures.ts";

const SCRIPT = join(import.meta.dirname, "..", "check-unpublished.sh");

let fixture: Fixture;

beforeEach(() => {
  fixture = makeFixture();
  writeFileSync(join(fixture.bin, "published.txt"), "docker.io/marquekey/server:1.0.0\n");
  writeFileSync(join(fixture.bin, "denied.txt"), "ghcr.io/marquekey/root:1.0.0\n");
  executable(
    fixture.bin,
    "docker",
    `for image; do :; done
grep -qxF "$image" "${fixture.bin}/published.txt" && { echo "Name: $image"; exit 0; }
grep -qxF "$image" "${fixture.bin}/denied.txt" && { echo "ERROR: failed to authorize: 403 Forbidden"; exit 1; }
case "$image" in
  ghcr.io/marquekey/new:*) echo "ERROR: ghcr.io/marquekey/new:1.0.0: denied: denied"; exit 1 ;;
  ghcr.io/marquekey/unknown:*) echo "ERROR: unexpected status: 404 Not Found: NAME_UNKNOWN: repository name not known to registry"; exit 1 ;;
  docker.io/marquekey/new:*) echo "ERROR: pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed"; exit 1 ;;
  docker.io/marquekey/denied:*) echo "ERROR: denied: requested access to the resource is denied"; exit 1 ;;
esac
echo "ERROR: $image: not found"
exit 1`,
  );
});

afterEach(() => fixture.cleanup());

function check(...images: string[]) {
  const result = spawnSync("bash", [SCRIPT, ...images], {
    encoding: "utf8",
    env: { PATH: `${fixture.bin}${delimiter}${basePath()}` },
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test("tags that do not exist yet pass", () => {
  const result = check("docker.io/marquekey/server:1.0.1", "ghcr.io/marquekey/server:1.0.1");
  expect(result.status).toBe(0);
  expect(result.output).toContain("docker.io/marquekey/server:1.0.1 is not published yet");
});

test("a tag already published fails: a signed release is never replaced", () => {
  const result = check("docker.io/marquekey/server:1.0.1", "docker.io/marquekey/server:1.0.0");
  expect(result.status).toBe(1);
  expect(result.output).toContain("docker.io/marquekey/server:1.0.0 is already published");
});

test("an answer that is not a clear not found fails closed", () => {
  const result = check("ghcr.io/marquekey/root:1.0.0");
  expect(result.status).toBe(1);
  expect(result.output).toContain("cannot tell whether ghcr.io/marquekey/root:1.0.0 is published");
});

test("a repository that does not exist yet in GHCR or Docker Hub passes, the first release creates it", () => {
  const result = check(
    "ghcr.io/marquekey/new:1.0.0",
    "ghcr.io/marquekey/unknown:1.0.0",
    "docker.io/marquekey/new:1.0.0",
  );
  expect(result.status).toBe(0);
  expect(result.output).toContain("the repository of ghcr.io/marquekey/new:1.0.0 does not exist yet");
  expect(result.output).toContain("the repository of docker.io/marquekey/new:1.0.0 does not exist yet");
});

test("a denied answer of Docker Hub is not a missing repository and fails closed", () => {
  const result = check("docker.io/marquekey/denied:1.0.0");
  expect(result.status).toBe(1);
  expect(result.output).toContain("cannot tell whether docker.io/marquekey/denied:1.0.0 is published");
});
