import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseManifestSchema, signerIdentity } from "@marquekey/contracts/release-manifest";
import { inheritedPriorities, MINIMUM_VERSION, pinnedImages } from "./install.render.ts";

const RENDERER = fileURLToPath(new URL("./install.render.ts", import.meta.url));
const SERVER = `ghcr.io/marquekey/server@sha256:${"a".repeat(64)}`;

function render(out: string, version: string, extra: string[] = []) {
  return spawnSync(
    process.execPath,
    [
      RENDERER,
      "--version",
      version,
      "--server-image",
      SERVER,
      "--repository",
      "example-org/example-repo",
      "--installer-url",
      "https://get.example.test/install.sh",
      "--updates-url",
      "https://get.example.test/releases",
      "--released-at",
      "2026-11-15T10:00:00.000Z",
      "--out",
      out,
      ...extra,
    ],
    { encoding: "utf8" },
  );
}

async function withOut(run: (out: string) => Promise<void>) {
  const out = await mkdtemp(join(tmpdir(), "marquekey-render-"));
  try {
    await run(out);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

const manifestOf = async (out: string) => JSON.parse(await readFile(join(out, "release-manifest.json"), "utf8"));

test("the renderer writes a manifest that the contract accepts, the versioned installer and its copy without version", () =>
  withOut(async (out) => {
    const built = render(out, "1.2.0", ["--priority", "security", "--notes", "Fixes a leak"]);
    expect(built.status).toBe(0);
    const manifest = releaseManifestSchema.parse(await manifestOf(out));
    expect(manifest).toEqual({
      schema: 1,
      version: "1.2.0",
      channel: "stable",
      minimumVersion: MINIMUM_VERSION,
      releasedAt: "2026-11-15T10:00:00Z",
      notes: "Fixes a leak",
      priority: "security",
      previousPriorities: {},
      postgresMajor: Number(/postgres:(\d+)/.exec((await pinnedImages()).postgres)?.[1]),
    });
    const versioned = await readFile(join(out, "1.2.0/install.sh"), "utf8");
    expect(await readFile(join(out, "install.sh"), "utf8")).toBe(versioned);
    expect(versioned).toContain("VERSION='1.2.0'\n");
    expect(versioned).toContain(`MINIMUM_VERSION='${MINIMUM_VERSION}'\n`);
    expect(versioned).toContain(`POSTGRES_MAJOR='${manifest.postgresMajor}'\n`);
    expect(versioned).toContain("UPDATES_URL='https://get.example.test/releases'\n");
    expect(versioned).toContain("RELEASE_REPOSITORY='example-org/example-repo'\n");
  }));

test("a dry run validates everything and writes nothing, and a bad priority stops it", () =>
  withOut(async (out) => {
    const dry = render(out, "1.2.0", ["--dry-run"]);
    expect(dry.status).toBe(0);
    expect(await readdir(out)).toEqual([]);
    expect(render(out, "1.2.0", ["--priority", "critical"]).status).toBe(2);
    expect(render(out, "1.2", ["--dry-run"]).status).not.toBe(0);
    expect(render(out, "1.2.0", ["--dry-run", "--notes", "x".repeat(4001)]).status).not.toBe(0);
  }));

test("previousPriorities carries the earlier priorities through standard releases, and a re-run of the same tag does not inherit itself", () =>
  withOut(async (root) => {
    const steps: [string, string, string[]][] = [
      ["0.1.0", "a", ["--priority", "security"]],
      ["0.2.0", "b", ["--previous-manifest", join(root, "a", "release-manifest.json")]],
      ["0.3.0", "c", ["--previous-manifest", join(root, "b", "release-manifest.json")]],
      ["0.4.0", "d", ["--previous-manifest", join(root, "c", "release-manifest.json"), "--priority", "urgent"]],
      ["0.4.0", "e", ["--previous-manifest", join(root, "d", "release-manifest.json")]],
    ];
    for (const [version, label, extra] of steps) {
      const built = render(join(root, label), version, extra);
      expect(built.status).toBe(0);
    }
    const chained = await manifestOf(join(root, "c"));
    expect(chained.priority).toBe("standard");
    expect(chained.previousPriorities).toEqual({ "0.1.0": "security" });
    const urgent = await manifestOf(join(root, "d"));
    expect(urgent).toMatchObject({ priority: "urgent", previousPriorities: { "0.1.0": "security" } });
    const rerun = render(join(root, "e"), "0.4.0", ["--previous-manifest", join(root, "d", "release-manifest.json")]);
    expect(rerun.stdout).toContain("release: rerun");
    const rebuilt = await manifestOf(join(root, "e"));
    expect(rebuilt.priority).toBe("standard");
    expect(rebuilt.previousPriorities).toEqual({ "0.1.0": "security" });
  }));

test("a backport of an earlier minor publishes the versioned installer without a manifest", () =>
  withOut(async (root) => {
    expect(render(join(root, "new"), "0.5.0").status).toBe(0);
    const backport = render(join(root, "old"), "0.4.3", [
      "--previous-manifest",
      join(root, "new", "release-manifest.json"),
      "--priority",
      "security",
    ]);
    expect(backport.status).toBe(0);
    expect(backport.stdout).toContain("release: backport");
    expect((await readdir(join(root, "old"))).sort()).toEqual(["0.4.3", "install.sh"]);
    expect(await readFile(join(root, "old", "0.4.3", "install.sh"), "utf8")).toContain("VERSION='0.4.3'\n");
  }));

test("the earlier priorities keep the 100 newest versions in semver order", () => {
  const versions = [
    ...Array.from({ length: 60 }, (_, patch) => `0.9.${patch}`),
    ...Array.from({ length: 60 }, (_, patch) => `0.10.${patch}`),
  ];
  const previous = releaseManifestSchema.parse({
    schema: 1,
    version: "0.10.60",
    channel: "stable",
    minimumVersion: "0.0.0",
    releasedAt: "2026-11-15T10:00:00Z",
    notes: "",
    priority: "urgent",
    previousPriorities: Object.fromEntries(versions.slice(20).map((version) => [version, "security"])),
    postgresMajor: 18,
  });
  const kept = inheritedPriorities(previous, "0.11.0");
  expect(Object.keys(kept)).toHaveLength(100);
  expect(kept["0.10.60"]).toBe("urgent");
  expect(Object.keys(kept)).toContain("0.9.21");
  expect(Object.keys(kept)).not.toContain("0.9.20");
});

test("--print-identity prints the pattern of every version tag, or the exact identity of one tag", () => {
  const print = (extra: string[]) =>
    spawnSync(process.execPath, [RENDERER, "--print-identity", "--repository", "example-org/example-repo", ...extra], {
      encoding: "utf8",
    }).stdout;
  expect(print([])).toContain(`IDENTITY=${signerIdentity("example-org/example-repo")}\n`);
  expect(print(["--tag", "v1.2.0"])).toContain(`IDENTITY=${signerIdentity("example-org/example-repo", "v1.2.0")}\n`);
});

test("the renderer refuses a previous manifest that is not a release manifest", () =>
  withOut(async (out) => {
    await writeFile(join(out, "previous.json"), JSON.stringify({ version: "0.1.0" }));
    expect(render(join(out, "x"), "0.2.0", ["--previous-manifest", join(out, "previous.json")]).status).not.toBe(0);
  }));
