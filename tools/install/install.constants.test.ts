import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { signerIdentity } from "@marquekey/installer";
import { readInstallerTemplate } from "./install.render.ts";

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

test("the installer, the image and the API agree on the user id and the port of the server", async () => {
  const template = await readInstallerTemplate();
  const dockerfile = await read("../../apps/api/Dockerfile");
  const config = await read("../../apps/api/src/infra/config.ts");
  const uid = template.match(/^SERVER_UID=(\d+)$/m)?.[1];
  const port = template.match(/^SERVER_PORT=(\d+)$/m)?.[1];
  expect(dockerfile).toContain(`--uid ${uid} --gid ${uid}`);
  expect(dockerfile).toContain(`USER ${uid}:${uid}`);
  expect(dockerfile).toContain(`EXPOSE ${port}`);
  expect(config).toContain(`.default(${port})`);
});

test("release.yml signs and verifies with the identity the renderer pins", async () => {
  const workflow = await read("../../.github/workflows/release.yml");
  expect(workflow).toContain("bun tools/install/install.render.ts --print-identity");
  expect(workflow).toContain("cosign sign-blob --yes --bundle dist/install.sh.bundle dist/install.sh");
  expect(signerIdentity("example-org/example.repo")).toBe(
    "^https://github\\.com/example-org/example\\.repo/\\.github/workflows/release\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$",
  );
});
