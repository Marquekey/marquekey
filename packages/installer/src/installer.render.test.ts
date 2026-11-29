import { expect, test } from "bun:test";
import { renderBody, renderInstaller, signerIdentity } from "./installer.render.ts";

const TEMPLATE = '#!/bin/sh\nset -eu\n# @release\necho "$VERSION $SERVER_IMAGE"\n';
const digest = (char: string) => `sha256:${char.repeat(64)}`;
const RELEASE = {
  version: "1.2.3",
  minimumVersion: "1.0.0",
  repository: "example-org/example-repo",
  installerUrl: "https://get.example.test/install.sh",
  updatesUrl: "https://get.example.test/releases",
  images: {
    server: `docker.io/example/server@${digest("a")}`,
    postgres: `docker.io/library/postgres:18-alpine@${digest("b")}`,
    caddy: `docker.io/library/caddy:2-alpine@${digest("c")}`,
    cosign: `ghcr.io/sigstore/cosign/cosign:v2@${digest("d")}`,
  },
};

test("the release values replace the marker, quoted, and the identity is the release workflow on a version tag", () => {
  const body = renderBody(TEMPLATE, RELEASE);
  expect(body).toContain("VERSION='1.2.3'\n");
  expect(body).toContain(`SERVER_IMAGE='docker.io/example/server@${digest("a")}'`);
  expect(body).not.toContain("# @release");
  expect(body).toContain("MINIMUM_VERSION='1.0.0'\nPOSTGRES_MAJOR='18'\n");
  expect(body).toContain("RELEASE_REPOSITORY='example-org/example-repo'\n");
  expect(body).toContain("UPDATES_URL='https://get.example.test/releases'\n");
  expect(renderBody(TEMPLATE, { ...RELEASE, updatesUrl: "" })).toContain("UPDATES_URL=''\n");
  expect(body).toContain("release\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$'\nSIGNER_TAG_PREFIX=");
  expect(body).toContain(`SIGNER_TAG_PREFIX='${signerIdentity(RELEASE.repository, "v")}'\nSIGNER_ISSUER=`);
  const identity = new RegExp(signerIdentity(RELEASE.repository));
  expect(
    identity.test("https://github.com/example-org/example-repo/.github/workflows/release.yml@refs/tags/v1.0.0"),
  ).toBe(true);
  expect(identity.test("https://github.com/example-org/example-repo/.github/workflows/ci.yml@refs/tags/v1.0.0")).toBe(
    false,
  );
  expect(
    identity.test("https://github.com/example-org/example-repo/.github/workflows/release.yml@refs/heads/main"),
  ).toBe(false);
  expect(identity.test("https://github.com/other/example-repo/.github/workflows/release.yml@refs/tags/v1.0.0")).toBe(
    false,
  );
});

test("an image without a digest, a bad version or an injected value is refused", () => {
  expect(() => renderBody(TEMPLATE, { ...RELEASE, version: "1.2" })).toThrow();
  expect(() =>
    renderBody(TEMPLATE, { ...RELEASE, images: { ...RELEASE.images, server: "docker.io/example/server:latest" } }),
  ).toThrow();
  expect(() => renderBody(TEMPLATE, { ...RELEASE, installerUrl: "https://get.example.test/'$(id)'" })).toThrow();
  expect(() => renderBody(TEMPLATE, { ...RELEASE, installerUrl: "https://get.example.test" })).toThrow();
  expect(() =>
    renderBody(TEMPLATE, { ...RELEASE, installerUrl: "https://get.example.test/install.sh.bundle" }),
  ).toThrow();
  expect(() => renderBody(TEMPLATE, { ...RELEASE, extra: true })).toThrow();
  expect(() => renderBody(TEMPLATE, { ...RELEASE, updatesUrl: "https://get.example.test/releases/" })).toThrow();
  expect(() => renderBody(TEMPLATE, { ...RELEASE, updatesUrl: "http://get.example.test/releases" })).toThrow();
  expect(() => renderBody(TEMPLATE, { ...RELEASE, minimumVersion: "1" })).toThrow();
  expect(() =>
    renderBody(TEMPLATE, {
      ...RELEASE,
      images: { ...RELEASE.images, postgres: `docker.io/library/postgres@${digest("b")}` },
    }),
  ).toThrow();
  expect(() => renderBody("#!/bin/sh\n", RELEASE)).toThrow("# @release");
});

test("the installer is a bootstrap that writes the body to a file and runs it with the arguments", () => {
  const script = renderInstaller(TEMPLATE, RELEASE);
  expect(script.startsWith("#!/bin/sh\nset -eu\n")).toBe(true);
  expect(script).toContain("cat >\"$body\" <<'__MARQUEKEY_INSTALLER_BODY__'\n#!/bin/sh");
  expect(script).toContain('sh "$body" "$@"');
});
