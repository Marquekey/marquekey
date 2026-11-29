import assert from "node:assert/strict";
import { test } from "node:test";
import {
  badgeSvg,
  CATEGORIES,
  conformancePlan,
  DELIST_AFTER_DAYS,
  isListed,
  ManifestSchema,
  nextStatus,
  parseManifestText,
  readManifests,
  referenceIds,
  requiredCategories,
  type SdkManifest,
  sdksPage,
  updateStatus,
} from "./build-sdks.ts";

const MANIFEST = `
id: python-acme   # the file name
name: marquekey-verify (Python)
language: python
repository: https://github.com/acme/marquekey-verify
license: MIT
maintainers: [acme, "bob"]
version: 1.3.0
image: ghcr.io/acme/verify@sha256:${"a".repeat(64)}
command: ["marquekey-verify-conformance"]
dev_root_command: ["marquekey-verify-conformance", "--dev-root"]
scope: verify
artifacts: false
`;

function manifest(overrides: Partial<SdkManifest> = {}): SdkManifest {
  return {
    id: "python-acme",
    name: "marquekey-verify (Python)",
    language: "python",
    repository: "https://github.com/acme/marquekey-verify",
    license: "MIT",
    maintainers: ["acme"],
    version: "1.3.0",
    scope: "verify",
    artifacts: false,
    ...overrides,
  };
}

test("the manifest parser reads scalars, flow lists, quotes and comments", () => {
  const parsed = parseManifestText(MANIFEST);
  assert.equal(parsed.id, "python-acme");
  assert.deepEqual(parsed.maintainers, ["acme", "bob"]);
  assert.deepEqual(parsed.command, ["marquekey-verify-conformance"]);
  assert.equal(parsed.artifacts, false);
  assert.throws(() => parseManifestText("id: a\nid: b\n"), /repeats id/);
  assert.throws(() => parseManifestText("- nope\n"), /not "key: value"/);
});

test("the categories follow the scope and the artifacts flag", () => {
  assert.deepEqual(requiredCategories(manifest()), ["valid", "grace", "expired", "errors", "revocation", "composite"]);
  assert.deepEqual(requiredCategories(manifest({ scope: "full", artifacts: true })).slice(-3), [
    "composite",
    "requests",
    "artifacts",
  ]);
});

test("a community SDK needs an image pinned by digest and the official ones do not", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "sdks-"));
  try {
    await mkdir(join(dir, "content/sdks"), { recursive: true });
    await writeFile(join(dir, "content/sdks/python-acme.yaml"), MANIFEST);
    assert.equal((await readManifests(dir))[0]?.id, "python-acme");
    await writeFile(
      join(dir, "content/sdks/python-acme.yaml"),
      MANIFEST.replace(/image: .*/, "image: ghcr.io/acme/verify:latest"),
    );
    await assert.rejects(readManifests(dir), /python-acme\.yaml/);
    await writeFile(join(dir, "content/sdks/python-acme.yaml"), MANIFEST.replace(/dev_root_command: .*\n/, ""));
    await assert.rejects(readManifests(dir), /dev_root_command/);
    await writeFile(
      join(dir, "content/sdks/python-acme.yaml"),
      MANIFEST.replace(
        'command: ["marquekey-verify-conformance"]',
        'command: ["x", "--dev-root-command", "bash", "-c", "id"]',
      ),
    );
    await assert.rejects(readManifests(dir), /--dev-root-command/);
    await writeFile(
      join(dir, "content/sdks/python-acme.yaml"),
      MANIFEST.replace("license: MIT", "license: Proprietary"),
    );
    await assert.rejects(readManifests(dir), /license/);
    await writeFile(
      join(dir, "content/sdks/other.yaml"),
      `${MANIFEST.replace("id: python-acme", "id: python-marquekey")
        .replace(/image: .*\n/, "")
        .replace(/^(dev_root_)?command: .*\n/gm, "")}official: true\n`,
    );
    await assert.rejects(readManifests(dir), /must match the file name|python-acme\.yaml/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the first red night is failing, a green one recovers and 60 red days delist", () => {
  const failing = nextStatus(undefined, false, "2026-01-01");
  assert.deepEqual(failing, { status: "failing", checkedAt: "2026-01-01", failingSince: "2026-01-01" });
  assert.equal(nextStatus(failing, true, "2026-01-02").status, "passing");
  assert.equal(nextStatus(failing, false, "2026-01-02").failingSince, "2026-01-01");
  assert.equal(nextStatus(failing, false, "2026-03-01").status, "failing");
  assert.equal(nextStatus(failing, false, "2026-03-02").status, "delisted");
  assert.equal(DELIST_AFTER_DAYS, 60);
  assert.deepEqual(nextStatus(failing, false, "2026-03-02"), {
    status: "delisted",
    checkedAt: "2026-03-02",
    failingSince: "2026-01-01",
    delistedAt: "2026-03-02",
  });
});

test("a delisted SDK keeps its delistedAt while red and is listed again after a green run", () => {
  const delisted = nextStatus(
    { status: "failing", checkedAt: "2026-03-01", failingSince: "2026-01-01" },
    false,
    "2026-03-02",
  );
  const stillRed = nextStatus(delisted, false, "2026-03-10");
  assert.deepEqual(stillRed, { ...delisted, checkedAt: "2026-03-10" });
  const green = nextStatus(stillRed, true, "2026-04-01");
  assert.deepEqual(green, { status: "passing", checkedAt: "2026-04-01" });
  assert.equal(isListed(manifest(), green), true);
  assert.equal(isListed(manifest(), stillRed), false);
});

test("the plan builds the official SDKs that have no image and the reference runner covers the rest", () => {
  const community = manifest({
    image: `ghcr.io/acme/verify@sha256:${"a".repeat(64)}`,
    command: ["verify"],
    dev_root_command: ["verify", "--dev-root"],
  });
  const python = manifest({ id: "python-marquekey", official: true });
  const ts = manifest({ id: "marquekey-ts", official: true, scope: "full" });
  const plan = conformancePlan([community, python, ts]);
  assert.deepEqual(
    plan.map(({ id, build }) => [id, build]),
    [
      ["python-acme", undefined],
      ["python-marquekey", "packages/sdk-py"],
    ],
  );
  assert.equal(plan[1]?.categories, "valid,grace,expired,errors,revocation,composite");
  assert.deepEqual(referenceIds([community, python, ts]), ["marquekey-ts"]);
});

test("a run without a result keeps the previous status and unknown ids are dropped", () => {
  const previous = {
    "python-acme": { status: "passing" as const, checkedAt: "2026-01-01" },
    gone: { status: "passing" as const, checkedAt: "2026-01-01" },
  };
  assert.deepEqual(updateStatus([manifest()], previous, {}, "2026-01-02"), { "python-acme": previous["python-acme"] });
  assert.equal(
    updateStatus([manifest()], previous, { "python-acme": false }, "2026-01-02")["python-acme"]?.status,
    "failing",
  );
});

test("the page lists official SDKs first, shows failing and pending and hides the delisted", () => {
  const official = manifest({ id: "marquekey-ts", name: "Marquekey TS", official: true, scope: "full" });
  const hidden = manifest({ id: "old", name: "Old", delisted_at: "2026-01-01" });
  const dropped = manifest({ id: "dropped", name: "Dropped" });
  const page = sdksPage([manifest(), official, hidden, dropped], {
    "python-acme": { status: "failing", checkedAt: "2026-02-01", failingSince: "2026-01-20" },
    dropped: { status: "delisted", checkedAt: "2026-02-01" },
  });
  assert.ok(page.indexOf("Marquekey TS") < page.indexOf("marquekey-verify (Python)"));
  assert.match(page, /\| failing \| 2026-02-01 \|/);
  assert.match(page, /\| pending \| - \|/);
  assert.doesNotMatch(page, /Old|Dropped/);
  assert.ok(!page.includes("—"));
});

test("the badge says the scope and the status", () => {
  assert.match(badgeSvg("marquekey verify", "passing"), /aria-label="marquekey verify: passing"/);
});

test("the version is semver, the language a plain word and the repository https", () => {
  const valid = ManifestSchema.safeParse({
    ...manifest({ id: "marquekey-ts", official: true }),
    version: "1.3.0-rc.1+build.5",
    language: "c++",
  });
  assert.ok(valid.success);
  for (const overrides of [
    { version: "[1.0.0](javascript:alert(1))" },
    { version: "v1.0.0" },
    { language: "python](https://evil.example)" },
    { language: "Python" },
    { repository: "javascript:alert(1)" },
    { repository: "http://github.com/acme/x" },
  ]) {
    assert.equal(
      ManifestSchema.safeParse({ ...manifest({ id: "marquekey-ts", official: true }), ...overrides }).success,
      false,
      JSON.stringify(overrides),
    );
  }
});

test("a flow list keeps the commas inside quotes", () => {
  const parsed = parseManifestText(
    'command: ["verify", "--format=a,b"]\nmaintainers: ["Acme, Inc.", bob]\ndev_root_command: [\'a,b\', c]\n',
  );
  assert.deepEqual(parsed.command, ["verify", "--format=a,b"]);
  assert.deepEqual(parsed.maintainers, ["Acme, Inc.", "bob"]);
  assert.deepEqual(parsed.dev_root_command, ["a,b", "c"]);
  assert.deepEqual(parseManifestText("command: []\n").command, []);
});

test("only the reference SDKs can say official", () => {
  assert.equal(ManifestSchema.safeParse(manifest({ id: "acme-x", official: true })).success, false);
  assert.equal(ManifestSchema.safeParse(manifest({ id: "marquekey-ts", official: true })).success, true);
});

test("every required category exists in the vectors index", async () => {
  const { readFile } = await import("node:fs/promises");
  const index = JSON.parse(
    await readFile(new URL("../../../packages/format/vectors/v1/index.json", import.meta.url), "utf8"),
  ) as { vectors: { category: string }[] };
  const known = new Set(index.vectors.map((vector) => vector.category));
  for (const category of [...new Set(Object.values(CATEGORIES).flat()), "artifacts"]) {
    assert.ok(known.has(category), category);
  }
});

test("the kind column names Official or Community and matches every row", () => {
  const official = manifest({ id: "marquekey-ts", name: "Marquekey TS", official: true, scope: "full" });
  const lines = sdksPage([manifest(), official], {}).split("\n");
  const header = lines.find((line) => line.startsWith("| SDK |")) ?? "";
  assert.match(header, /\| Kind \|/);
  assert.doesNotMatch(header, /Maintained by/);
  const kindAt = header.split("|").findIndex((column) => column.trim() === "Kind");
  const kinds = lines
    .filter((line) => line.startsWith("| ") && !line.startsWith("| SDK |"))
    .map((line) => line.split("|")[kindAt]?.trim());
  assert.deepEqual(kinds, ["Official", "Community"]);
});
