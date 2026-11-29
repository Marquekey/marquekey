import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderBody } from "@marquekey/installer";
import { pinnedImages, readInstallerTemplate, renderRelease } from "./install.render.ts";

const SHELLCHECK_IMAGE = "koalaman/shellcheck:v0.11.0";
const SHELLCHECK_OPTIONS = ["--shell=sh"];
const SAMPLE = {
  version: "0.0.0",
  serverImage: `ghcr.io/marquekey/server@sha256:${"0".repeat(64)}`,
  repository: "marquekey/marquekey",
  installerUrl: "https://get.marquekey.com/install.sh",
};

const directory = await mkdtemp(join(tmpdir(), "marquekey-installer-lint-"));
try {
  await writeFile(join(directory, "install.sh"), await renderRelease(SAMPLE));
  const { serverImage, ...release } = SAMPLE;
  const minimumVersion = "0.0.0";
  const updatesUrl = "https://get.marquekey.com/releases";
  await writeFile(
    join(directory, "body.sh"),
    renderBody(await readInstallerTemplate(), {
      ...release,
      minimumVersion,
      updatesUrl,
      images: { server: serverImage, ...(await pinnedImages()) },
    }),
  );
  const local = ["/opt/homebrew/bin/shellcheck", "/usr/local/bin/shellcheck", "/usr/bin/shellcheck"].find((path) =>
    existsSync(path),
  );
  const result = local
    ? spawnSync(local, [...SHELLCHECK_OPTIONS, "install.sh", "body.sh"], { cwd: directory, stdio: "inherit" })
    : spawnSync(
        "docker",
        [
          "run",
          "--rm",
          "-v",
          `${directory}:/mnt:ro`,
          "-w",
          "/mnt",
          SHELLCHECK_IMAGE,
          ...SHELLCHECK_OPTIONS,
          "install.sh",
          "body.sh",
        ],
        { stdio: "inherit" },
      );
  if (result.status !== 0) {
    console.error("shellcheck found problems in the installer");
    process.exitCode = 1;
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
