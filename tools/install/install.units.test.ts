import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readUnits } from "./install.render.ts";

const UNITS = fileURLToPath(new URL("./units", import.meta.url));
const hasDocker = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;

test("the units are the five of the spec, the path watches only finished requests (a .tmp never triggers it) with its rate limit, OnFailure and the resume before the path", async () => {
  const units = await readUnits();
  expect(Object.keys(units).sort()).toEqual([
    "marquekey-update-heartbeat.service",
    "marquekey-update-heartbeat.timer",
    "marquekey-update-resume.service",
    "marquekey-update.path",
    "marquekey-update.service",
  ]);
  expect(units["marquekey-update.path"]).toContain("PathExistsGlob=/opt/marquekey/update/requests/*.req\n");
  expect(units["marquekey-update.path"]).not.toContain("DirectoryNotEmpty=");
  expect(units["marquekey-update.path"]).toContain("TriggerLimitIntervalSec=60\nTriggerLimitBurst=5\n");
  expect(units["marquekey-update.service"]).toContain("Type=oneshot\n");
  expect(units["marquekey-update.service"]).toContain("OnFailure=marquekey-update-resume.service\n");
  expect(units["marquekey-update.service"]).toContain("ExecStart=/usr/local/bin/marquekey-admin update --claim\n");
  expect(units["marquekey-update-resume.service"]).toContain("Before=marquekey-update.path\n");
  expect(units["marquekey-update-heartbeat.timer"]).toContain("OnUnitActiveSec=1h\n");
});

test.skipIf(!hasDocker)(
  "systemd-analyze verify accepts the units",
  () => {
    const script = [
      "apt-get update -qq >/dev/null 2>&1",
      "apt-get install -y -qq systemd >/dev/null 2>&1",
      "printf '#!/bin/sh\\n' >/usr/local/bin/marquekey-admin",
      "chmod 755 /usr/local/bin/marquekey-admin",
      "cp /units/* /etc/systemd/system/",
      "systemd-analyze verify /etc/systemd/system/marquekey-update*",
    ].join(" && ");
    const result = spawnSync(
      "docker",
      ["run", "--rm", "-v", `${UNITS}:/units:ro`, "ubuntu:24.04", "sh", "-c", script],
      {
        encoding: "utf8",
      },
    );
    expect(`${result.stdout}${result.stderr}`).toBe("");
    expect(result.status).toBe(0);
  },
  300_000,
);
