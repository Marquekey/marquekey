import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { renderBody } from "@marquekey/installer";
import { pinnedImages, readInstallerTemplate } from "./install.render.ts";

const CLI_IMAGE = "docker:28.5.1-cli";
const PULL_TIMEOUT_MS = 300_000;
const TIMEOUT = 300_000;
const { cosign: COSIGN_IMAGE } = await pinnedImages();

function docker(args: string[], input?: string, timeout = PULL_TIMEOUT_MS) {
  const result = spawnSync("docker", args, { input, encoding: "utf8", timeout });
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const present = (image: string) =>
  docker(["image", "inspect", image]).code === 0 || docker(["pull", "--quiet", image]).code === 0;

const available = docker(["info"]).code === 0 && present(COSIGN_IMAGE) && present(CLI_IMAGE);

const SIGNED_RELEASE = "https://github.com/sigstore/cosign/releases/download/v3.0.2";
const SIGNED = {
  artifact: {
    name: "cosign_checksums.txt",
    sha256: "261875ae0067f84dc0b4bfe44275392f06a258362acc14516861e5d8fca17dbd",
  },
  bundle: {
    name: "cosign_checksums.txt.sigstore.json",
    sha256: "14c559dcca7619074951d49f81a31062543a67b3e7293e8a468fcec2e7e439e6",
  },
  identity: "keyless@projectsigstore.iam.gserviceaccount.com",
  issuer: "https://accounts.google.com",
} as const;
const DOWNLOAD_TIMEOUT_MS = 30_000;

async function download(file: { name: string; sha256: string }): Promise<string | null> {
  try {
    const response = await fetch(`${SIGNED_RELEASE}/${file.name}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) {
      return null;
    }
    const text = await response.text();
    return createHash("sha256").update(text).digest("hex") === file.sha256 ? text : null;
  } catch {
    return null;
  }
}

const signedArtifact = available ? await download(SIGNED.artifact) : null;
const signedBundle = available ? await download(SIGNED.bundle) : null;
const online = signedArtifact !== null && signedBundle !== null;

const volume = `marquekey-cosign-test-${randomBytes(6).toString("hex")}`;
let mountpoint = "";
let host = "";

const inHost = (command: string, input?: string) => docker(["exec", "-i", host, "sh", "-c", command], input);

beforeAll(async () => {
  if (!available) {
    return;
  }
  expect(docker(["volume", "create", volume]).code).toBe(0);
  mountpoint = docker(["volume", "inspect", "--format", "{{.Mountpoint}}", volume]).stdout.trim();
  host = docker([
    "run",
    "-d",
    "--rm",
    "-v",
    "/var/run/docker.sock:/var/run/docker.sock",
    "-v",
    `${volume}:${mountpoint}`,
    CLI_IMAGE,
    "sleep",
    "600",
  ]).stdout.trim();
  const { cosign, ...images } = await pinnedImages();
  const body = renderBody(await readInstallerTemplate(), {
    version: "0.1.0",
    minimumVersion: "0.0.0",
    repository: "example-org/example-repo",
    installerUrl: "https://get.example.test/install.sh",
    updatesUrl: "",
    images: { server: `ghcr.io/marquekey/server@sha256:${"a".repeat(64)}`, cosign, ...images },
  });
  const callable = body.replace(/\nmain "\$@"\n?$/, '\n"$@"\n');
  expect(callable).not.toBe(body);
  expect(inHost("cat >/body.sh", callable).code).toBe(0);
  expect(
    inHost(
      `umask 077 && mkdir ${mountpoint}/blob && printf 'echo hi\\n' >${mountpoint}/blob/install.sh && printf '{}' >${mountpoint}/blob/install.sh.sigstore.json`,
    ).code,
  ).toBe(0);
}, TIMEOUT);

afterAll(() => {
  if (host) {
    docker(["rm", "-f", host]);
  }
  if (available) {
    docker(["volume", "rm", "-f", volume]);
  }
}, TIMEOUT);

test.skipIf(!available)(
  "the real cosign image cannot open the private files of the installer, and verify_installer hands it a copy it can read",
  () => {
    const direct = inHost(
      `docker run --rm -v ${mountpoint}/blob:/blob:ro '${COSIGN_IMAGE}' verify-blob --bundle /blob/install.sh.sigstore.json --certificate-identity x --certificate-oidc-issuer y /blob/install.sh`,
    );
    expect(direct.code).not.toBe(0);
    expect(direct.stderr + direct.stdout).toContain("permission denied");
    const result = inHost(`TMPDIR=${mountpoint} sh /body.sh verify_installer ${mountpoint}/blob 0.1.0`);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("cosign: ");
    expect(result.stderr).not.toContain("permission denied");
    expect(inHost(`ls -A ${mountpoint} | grep -v '^blob$' || true`).stdout.trim()).toBe("");
  },
  TIMEOUT,
);

test.skipIf(!available || !online)(
  "verify_installer accepts a real keyless signature with cosign as its own user on the private copy",
  () => {
    const signed = `${mountpoint}/signed`;
    expect(inHost(`umask 077 && mkdir ${signed} && cat >${signed}/install.sh`, signedArtifact ?? "").code).toBe(0);
    expect(inHost(`umask 077 && cat >${signed}/install.sh.sigstore.json`, signedBundle ?? "").code).toBe(0);
    expect(inHost(`stat -c '%a' ${signed} ${signed}/install.sh`).stdout.split("\n").slice(0, 2)).toEqual([
      "700",
      "600",
    ]);
    const seen = `${mountpoint}/docker-output`;
    const result = inHost(
      `TMPDIR=${mountpoint} sh /body.sh eval 'SIGNER_TAG_PREFIX=${SIGNED.identity}; SIGNER_ISSUER=${SIGNED.issuer}; docker() { command docker "$@" 2>&1 | tee -a ${seen}; }; verify_installer ${signed} ""'`,
    );
    expect(result.code).toBe(0);
    const output = inHost(`cat ${seen}`).stdout;
    expect(output).toContain("Verified OK");
    expect(output).not.toContain("permission denied");
    const run = inHost(`ls -A ${mountpoint} | grep -c '^tmp' || true`).stdout.trim();
    expect(run).toBe("0");
  },
  TIMEOUT,
);

const UNSIGNED_IMAGE =
  "docker.io/library/busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec";

test.skipIf(!available || !online)(
  "the real cosign refuses an unsigned image with the identity the installer pins, and nothing is installed",
  () => {
    expect(present(UNSIGNED_IMAGE)).toBe(true);
    const result = inHost(
      `TMPDIR=${mountpoint} sh /body.sh eval 'ROOT=${mountpoint}/opt; DOCKER_DIR=$ROOT/.docker; SERVER_IMAGE=${UNSIGNED_IMAGE}; verify_image'`,
    );
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("cosign: ");
    expect(result.stderr).toContain("no signatures found");
    expect(result.stderr).toContain(`the image ${UNSIGNED_IMAGE} is not signed by the release workflow of Marquekey`);
    expect(inHost(`test -e ${mountpoint}/opt/.env && echo present || echo absent`).stdout.trim()).toBe("absent");
  },
  TIMEOUT,
);
