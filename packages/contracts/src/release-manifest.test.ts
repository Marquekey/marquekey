import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
  compareVersions,
  effectivePriority,
  type PreviousPriorities,
  RELEASE_REPOSITORY_PATTERN,
  type ReleasePriority,
  releaseManifestSchema,
  signerIdentity,
  UPDATES_URL_PATTERN,
} from "./release-manifest.ts";

const MANIFEST = {
  schema: 1,
  version: "1.4.0",
  channel: "stable",
  minimumVersion: "1.0.0",
  releasedAt: "2026-11-15T10:00:00Z",
  notes: "Fixes",
  priority: "security",
  previousPriorities: { "1.3.0": "urgent" },
  postgresMajor: 18,
};

test("versions order as semver, with a prerelease below its release", () => {
  const ordered = ["0.0.0-dev", "0.0.0", "0.1.0", "0.1.9", "0.1.10", "0.2.0", "1.0.0-rc.1", "1.0.0", "10.0.0"];
  for (const [index, version] of ordered.entries()) {
    expect(compareVersions(version, version)).toBe(0);
    for (const later of ordered.slice(index + 1)) {
      expect(compareVersions(version, later)).toBe(-1);
      expect(compareVersions(later, version)).toBe(1);
    }
  }
});

test("the manifest takes one channel, schema 1, at most 100 earlier priorities and 4000 characters of notes", () => {
  expect(releaseManifestSchema.parse(MANIFEST).priority).toBe("security");
  const { priority: _, previousPriorities: __, ...bare } = MANIFEST;
  expect(releaseManifestSchema.parse(bare)).toMatchObject({ priority: "standard", previousPriorities: {} });
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, patch) => [`0.9.${patch}`, "security"]));
  for (const invalid of [
    { channel: "rc" },
    { schema: 2 },
    { previousPriorities: many },
    { notes: "x".repeat(4001) },
    { version: "1.4" },
    { version: "1.4.0-rc.1" },
    { priority: "critical" },
    { previousPriorities: { "1.3.0": "standard" } },
  ]) {
    expect(releaseManifestSchema.safeParse({ ...MANIFEST, ...invalid }).success).toBe(false);
  }
});

test("the effective priority is the highest among the available release and the skipped ones newer than the installed", () => {
  const priorityOf = (priority: ReleasePriority, previousPriorities: PreviousPriorities, installed = "0.1.0") =>
    effectivePriority({ version: "0.4.0", priority, previousPriorities }, installed);
  expect(priorityOf("standard", {})).toBe("standard");
  expect(priorityOf("security", {})).toBe("security");
  expect(priorityOf("urgent", {})).toBe("urgent");
  expect(priorityOf("urgent", { "0.3.0": "security" })).toBe("security");
  expect(priorityOf("security", { "0.3.0": "urgent" })).toBe("security");
  expect(priorityOf("standard", { "0.3.0": "urgent" })).toBe("urgent");
  expect(priorityOf("standard", { "0.2.0": "security" })).toBe("security");
  expect(priorityOf("standard", { "0.1.0": "urgent", "0.0.9": "security", "0.5.0": "urgent" })).toBe("standard");
  expect(priorityOf("standard", { "0.2.0": "security" }, "0.2.0")).toBe("standard");
});

test("the signer identity is the release workflow of the repository, on any version tag or on one exact tag", () => {
  const pattern = new RegExp(signerIdentity("example-org/example.repo"));
  const on = (tag: string, workflow = "release.yml", repository = "example-org/example.repo") =>
    `https://github.com/${repository}/.github/workflows/${workflow}@refs/tags/${tag}`;
  expect(pattern.test(on("v1.2.3"))).toBe(true);
  expect(pattern.test(on("v1.2.3", "cli-release.yml"))).toBe(false);
  expect(pattern.test(on("v1.2.3", "release.yml", "example-org/exampleXrepo"))).toBe(false);
  expect(pattern.test(on("cli/v1.2.3"))).toBe(false);
  expect(pattern.test(on("v1.2.3").replace("refs/tags/v1.2.3", "refs/heads/main"))).toBe(false);
  expect(signerIdentity("example-org/example.repo", "v1.2.3")).toBe(on("v1.2.3"));
});

test("the trusted root of the server and the one the CLI embeds are the same file", async () => {
  const shared = await readFile(new URL("../sigstore/trusted_root.json", import.meta.url), "utf8");
  const cli = await readFile(new URL("../../../apps/cli/internal/update/trusted_root.json", import.meta.url), "utf8");
  expect(JSON.parse(shared).mediaType).toStartWith("application/vnd.dev.sigstore.trustedroot");
  expect(shared).toBe(cli);
});

test("the origin of the updates is https without a trailing slash, and the repository is owner/name", () => {
  for (const url of [
    "https://get.example.test/releases",
    "https://get.example.test:8443",
    "https://a.example.test/x/y",
  ]) {
    expect(UPDATES_URL_PATTERN.test(url)).toBe(true);
  }
  for (const url of [
    "http://get.example.test",
    "https://get.example.test/",
    "https://user:pw@get.example.test",
    "https://x.test/a b",
  ]) {
    expect(UPDATES_URL_PATTERN.test(url)).toBe(false);
  }
  expect(RELEASE_REPOSITORY_PATTERN.test("example-org/example.repo")).toBe(true);
  for (const repository of ["example-org", "a/b/c", "a b/c", "example-org/x'y"]) {
    expect(RELEASE_REPOSITORY_PATTERN.test(repository)).toBe(false);
  }
});
