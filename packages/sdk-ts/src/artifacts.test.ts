import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArtifactNotLicensedError } from "./errors.ts";
import { memoryStorage } from "./storage.ts";
import { DAY, START } from "./testing/fixtures.ts";
import { failureOf, useSdkHarness } from "./testing/harness.ts";
import type { License, LicenseStorage } from "./types.ts";

const sdk = useSdkHarness();
const SLUG = "cli";
const PACKAGE = "acme-linux-amd64.tar.gz";

let to = "";

beforeEach(async () => {
  to = await mkdtemp(join(tmpdir(), "marquekey-artifacts-"));
});

afterEach(async () => {
  await rm(to, { recursive: true, force: true });
});

async function savedMemory(storage: LicenseStorage) {
  return (await sdk.saved(storage)).memory as { maxPubByChannelName?: Record<string, number> };
}

async function installed(license: License, slug = SLUG, file = PACKAGE): Promise<void> {
  expect(await license.checkUpdate({ slug })).not.toBeNull();
  await license.download(file, { to });
}

describe("checkUpdate", () => {
  test("verifies the manifest and saves nothing until the install", async () => {
    await sdk.server.publishRelease({ slug: SLUG, version: "2.4.0", files: { [PACKAGE]: "binary" } });
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const before = await storage.read();
    const update = await license.checkUpdate({ slug: SLUG });
    expect([update?.name, update?.version, update?.channel]).toEqual([SLUG, "2.4.0", "stable"]);
    expect(update?.files.map((file) => file.path)).toEqual([PACKAGE]);
    expect(await storage.read()).toEqual(before);
    expect(sdk.server.latestRequests).toEqual([`/v1/instance/artifacts/latest?slug=${SLUG}`]);
    expect(sdk.server.received("artifacts/latest")[0]?.license).toBe(license.details?.licenseId);
    license.close();
  });

  test("says there is no update without a release, for the installed release and after withdrawing the last one", async () => {
    const license = await sdk.activated();
    expect(await license.checkUpdate({ slug: SLUG })).toBeNull();
    const first = await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "one" }, publishedAt: START - 10 });
    await installed(license);
    expect(await license.checkUpdate({ slug: SLUG })).toBeNull();
    const second = await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "two" }, publishedAt: START - 5 });
    await installed(license);
    sdk.server.yankRelease(second);
    expect(await license.checkUpdate({ slug: SLUG })).toBeNull();
    expect(sdk.server.received("artifacts/latest")).toHaveLength(5);
    expect(first.publishedAt).toBeLessThan(second.publishedAt);
    license.close();
  });

  test("a re-signed older signature of the installed release is no update, never an error", async () => {
    const license = await sdk.activated();
    const release = "art_01JC0B8Y2N4X8Z3D5F6G7H8J9K";
    const options = { slug: SLUG, release, files: { [PACKAGE]: "one" }, publishedAt: START - 10 };
    await sdk.server.publishRelease(options);
    await installed(license);
    await sdk.server.publishRelease({ ...options, issuedAt: START - 3600 });
    expect(await license.checkUpdate({ slug: SLUG })).toBeNull();
    license.close();
  });

  test("two artifacts of a channel never block each other", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    await sdk.server.publishRelease({ slug: "server", files: { "server.bin": "s" }, publishedAt: START - 2 });
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" }, publishedAt: START - 20 });
    await installed(license, "server", "server.bin");
    await installed(license);
    expect((await savedMemory(storage)).maxPubByChannelName).toEqual({
      "stable/server": START - 2,
      "stable/cli": START - 20,
    });
    license.close();
  });

  test("a license is needed", async () => {
    const license = await sdk.load();
    expect((await failureOf(() => license.checkUpdate({ slug: SLUG }))).code).toBe("invalid_license_key");
    license.close();
  });

  test("an activation the server lost is an error, not the absence of an update", async () => {
    const license = await sdk.activated();
    sdk.server.forget();
    expect((await failureOf(() => license.checkUpdate({ slug: SLUG }))).code).toBe("activation_not_found");
    license.close();
  });

  test("propagates the rejection of the API with its status", async () => {
    const license = await sdk.activated();
    sdk.server.canned.set("artifacts/latest", {
      status: 403,
      body: JSON.stringify({
        code: "artifact_not_licensed",
        message: "m",
        nextStep: "n",
        docUrl: "https://docs.marquekey.com/errors/artifact_not_licensed",
      }),
    });
    const failure = await failureOf(() => license.checkUpdate({ slug: SLUG }));
    expect(failure).toMatchObject({ code: "artifact_not_licensed", status: 403 });
    license.close();
  });

  test("artifact_not_licensed carries missing and upgradeUrl of the body (02 5.15.1)", async () => {
    const license = await sdk.activated();
    const problem = {
      code: "artifact_not_licensed",
      message: "m",
      nextStep: "n",
      docUrl: "https://docs.marquekey.com/errors/artifact_not_licensed",
    };
    sdk.server.canned.set("artifacts/latest", {
      status: 403,
      body: JSON.stringify({ ...problem, missing: "plan", upgradeUrl: "https://acme.test/upgrade" }),
    });
    const failure = await failureOf(() => license.checkUpdate({ slug: SLUG }));
    expect(failure).toBeInstanceOf(ArtifactNotLicensedError);
    expect(failure).toMatchObject({ missing: "plan", upgradeUrl: "https://acme.test/upgrade", status: 403 });
    sdk.server.canned.set("artifacts/latest", {
      status: 403,
      body: JSON.stringify({ ...problem, missing: "license", upgradeUrl: null }),
    });
    expect(await failureOf(() => license.checkUpdate({ slug: SLUG }))).toMatchObject({
      missing: "license",
      upgradeUrl: null,
    });
    license.close();
  });

  test("a manifest of another artifact or channel is refused as stale", async () => {
    const license = await sdk.activated();
    const { manifest, files } = await sdk.server.publishRelease({ slug: "server", files: { "s.bin": "s" } });
    const body = JSON.stringify({ manifest, files: files.map(({ content: _content, ...file }) => file) });
    sdk.server.canned.set("artifacts/latest", { status: 200, body });
    const wrongName = await failureOf(() => license.checkUpdate({ slug: SLUG }));
    expect([wrongName.code, wrongName.cause]).toEqual(["invalid_document", "stale_document"]);
    const wrongChannel = await failureOf(() => license.checkUpdate({ slug: "server", channel: "beta" }));
    expect([wrongChannel.code, wrongChannel.cause]).toEqual(["invalid_document", "stale_document"]);
    license.close();
  });

  test("a manifest that is altered or not signed by the issuer is invalid", async () => {
    const license = await sdk.activated();
    const { manifest } = await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" } });
    const altered = `${manifest.slice(0, -2)}${manifest.endsWith("AA") ? "AB" : "AA"}`;
    sdk.server.canned.set("artifacts/latest", {
      status: 200,
      body: JSON.stringify({ manifest: altered, files: [] }),
    });
    expect((await failureOf(() => license.checkUpdate({ slug: SLUG }))).code).toBe("invalid_document");
    license.close();
  });

  test("an expired manifest is artifact_manifest_expired, not an expired license", async () => {
    const license = await sdk.activated();
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" }, expiresAt: START + 60 });
    sdk.advance(2 * DAY);
    const failure = await failureOf(() => license.checkUpdate({ slug: SLUG }));
    expect(failure.code).toBe("artifact_manifest_expired");
    expect(failure.message).toContain(new Date((START + 60) * 1000).toISOString());
    license.close();
  });
});

describe("the channel of the installation", () => {
  test("is fixed by the first install, survives a deactivation and only that channel is asked", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    await sdk.server.publishRelease({ slug: SLUG, channel: "beta", files: { [PACKAGE]: "b" }, publishedAt: START - 1 });
    await sdk.server.publishRelease({ slug: SLUG, channel: "stable", files: { [PACKAGE]: "s" }, publishedAt: START });
    expect((await license.checkUpdate({ slug: SLUG, channel: "beta" }))?.channel).toBe("beta");
    await license.download(PACKAGE, { to });
    expect(await sdk.saved(storage)).toHaveProperty("updateChannel", "beta");
    expect((await failureOf(() => license.checkUpdate({ slug: SLUG, channel: "stable" }))).code).toBe("invalid_config");
    await sdk.server.publishRelease({ slug: SLUG, channel: "beta", files: { [PACKAGE]: "n" }, publishedAt: START + 1 });
    expect((await license.checkUpdate({ slug: SLUG }))?.pub).toBe(START + 1);
    expect(sdk.server.latestRequests.at(-1)).toBe(`/v1/instance/artifacts/latest?channel=beta&slug=${SLUG}`);
    await license.deactivate();
    expect(await sdk.saved(storage)).toHaveProperty("updateChannel", "beta");
    license.close();
  });
});

describe("download", () => {
  test("writes the verified file inside the directory, with its folders, and saves the rollback state", async () => {
    const nested = "bin/linux/acme";
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    await sdk.server.publishRelease({ slug: SLUG, files: { [nested]: "x".repeat(4096), [PACKAGE]: "two" } });
    await installed(license, SLUG, nested);
    expect(await readFile(join(to, nested), "utf8")).toBe("x".repeat(4096));
    expect((await savedMemory(storage)).maxPubByChannelName).toEqual({ "stable/cli": START });
    await license.download(PACKAGE, { to });
    expect((await readdir(to)).sort()).toEqual([PACKAGE, "bin"].sort());
    expect(sdk.server.received("artifacts/download")).toHaveLength(2);
    license.close();
  });

  test("a changed byte is artifact_integrity_failed, leaves no file and installs nothing", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    const release = await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "the original binary" } });
    sdk.server.tamperFile(release, PACKAGE, (content) => {
      const copy = Buffer.from(content);
      copy[3] = (copy[3] ?? 0) ^ 1;
      return copy;
    });
    expect(await license.checkUpdate({ slug: SLUG })).not.toBeNull();
    const failure = await failureOf(() => license.download(PACKAGE, { to }));
    expect(failure.code).toBe("artifact_integrity_failed");
    expect(await readdir(to)).toEqual([]);
    expect((await savedMemory(storage)).maxPubByChannelName).toBeUndefined();
    expect(await sdk.saved(storage)).not.toHaveProperty("updateChannel");
    license.close();
  });

  test("a failed download keeps the file a previous install left", async () => {
    const license = await sdk.activated();
    await writeFile(join(to, PACKAGE), "previous");
    const release = await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "new" } });
    sdk.server.tamperFile(release, PACKAGE, () => Buffer.from("bad"));
    await license.checkUpdate({ slug: SLUG });
    expect((await failureOf(() => license.download(PACKAGE, { to }))).code).toBe("artifact_integrity_failed");
    expect(await readFile(join(to, PACKAGE), "utf8")).toBe("previous");
    license.close();
  });

  test("a file longer or shorter than the manifest fails the same way", async () => {
    const license = await sdk.activated();
    const release = await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "exact" } });
    await license.checkUpdate({ slug: SLUG });
    sdk.server.tamperFile(release, PACKAGE, (content) => Buffer.concat([content, Buffer.from("more")]));
    expect((await failureOf(() => license.download(PACKAGE, { to }))).code).toBe("artifact_integrity_failed");
    sdk.server.tamperFile(release, PACKAGE, () => Buffer.from("ex"));
    expect((await failureOf(() => license.download(PACKAGE, { to }))).code).toBe("artifact_integrity_failed");
    expect(await readdir(to)).toEqual([]);
    license.close();
  });

  test("a folder of the destination that is a link is refused and nothing is written outside", async () => {
    const outside = join(to, "outside");
    const target = join(to, "target");
    await mkdir(outside);
    await mkdir(target);
    await symlink(outside, join(target, "bin"));
    const license = await sdk.activated();
    await sdk.server.publishRelease({ slug: SLUG, files: { "bin/acme": "x" } });
    await license.checkUpdate({ slug: SLUG });
    expect((await failureOf(() => license.download("bin/acme", { to: target }))).code).toBe("invalid_config");
    expect(await readdir(outside)).toEqual([]);
    license.close();
  });

  test("a link at the final path is replaced, never followed", async () => {
    const outside = join(to, "outside.txt");
    const target = join(to, "target");
    await mkdir(target);
    await writeFile(outside, "safe");
    await symlink(outside, join(target, PACKAGE));
    const license = await sdk.activated();
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "new" } });
    await license.checkUpdate({ slug: SLUG });
    await license.download(PACKAGE, { to: target });
    expect(await readFile(outside, "utf8")).toBe("safe");
    expect((await lstat(join(target, PACKAGE))).isSymbolicLink()).toBe(false);
    license.close();
  });

  test("download needs a checked update and a file of its manifest", async () => {
    const license = await sdk.activated();
    expect((await failureOf(() => license.download(PACKAGE, { to }))).code).toBe("invalid_config");
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" } });
    await license.checkUpdate({ slug: SLUG });
    const failure = await failureOf(() => license.download("../escape", { to }));
    expect(failure.code).toBe("invalid_config");
    expect(sdk.server.received("artifacts/download")).toHaveLength(0);
    license.close();
  });

  test("a URL that is plain http outside the machine or that redirects is never followed", async () => {
    const license = await sdk.activated();
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" } });
    await license.checkUpdate({ slug: SLUG });
    sdk.server.downloadUrl = "http://files.acme.test/x?sig=1";
    const insecure = await failureOf(() => license.download(PACKAGE, { to }));
    expect(insecure.code).toBe("server_error");
    sdk.server.downloadUrl = `${sdk.server.url}/signed-files/redirect`;
    const redirected = await failureOf(() => license.download(PACKAGE, { to }));
    expect(redirected).toMatchObject({ code: "server_error", status: 302 });
    expect(await readdir(to)).toEqual([]);
    license.close();
  });

  test("a release older than one installed meanwhile is refused at the install", async () => {
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" }, publishedAt: START - 200 });
    expect(await license.checkUpdate({ slug: SLUG })).not.toBeNull();
    const saved = await sdk.saved(storage);
    const memory = { ...(saved.memory as object), maxPubByChannelName: { "stable/cli": START - 150 } };
    await storage.write({ version: 90, data: JSON.stringify({ ...saved, memory }) });
    await license.reload();
    const failure = await failureOf(() => license.download(PACKAGE, { to }));
    expect([failure.code, failure.cause]).toEqual(["invalid_document", "stale_document"]);
    expect(existsSync(join(to, PACKAGE))).toBe(false);
    license.close();
  });

  test("a stalled transfer is network_error and leaves no file", async () => {
    const license = await sdk.activated(memoryStorage(), { timeoutMs: 50 });
    await sdk.server.publishRelease({ slug: SLUG, files: { [PACKAGE]: "c" } });
    await license.checkUpdate({ slug: SLUG });
    sdk.server.stallFiles = true;
    expect((await failureOf(() => license.download(PACKAGE, { to }))).code).toBe("network_error");
    expect(await readdir(to)).toEqual([]);
    license.close();
  });
});
