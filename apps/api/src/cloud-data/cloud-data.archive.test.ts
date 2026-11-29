import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArchiveError,
  EXPORT_FORMAT_VERSION,
  type ExportManifest,
  openArchive,
  sealArchive,
} from "./cloud-data.archive.ts";

const PASSPHRASE = "correct horse battery staple";
const LIMITS = { maxBytes: 1024 * 1024 };
const work = await mkdtemp(join(tmpdir(), "cloud-data-archive-test-"));

afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

const manifest: ExportManifest = {
  formatVersion: EXPORT_FORMAT_VERSION,
  kind: "marquekey-vendor-export",
  exportId: "exp_test",
  vendorId: "ven_test",
  vendorSlug: "test",
  scope: "test",
  schemaVersion: 1,
  createdAt: "2026-11-03T00:00:00.000Z",
  tables: {},
};

const sealed = join(work, "sealed.age");
await sealArchive({ work, manifest, key: { passphrase: PASSPHRASE }, target: sealed });

async function withWorkFactor(logN: number) {
  const text = (await readFile(sealed)).toString("latin1");
  const changed = text.replace(/^(-> scrypt \S+) 18$/m, `$1 ${logN}`);
  expect(changed).not.toBe(text);
  const path = join(work, `sealed-${logN}.age`);
  await writeFile(path, Buffer.from(changed, "latin1"));
  return path;
}

async function openWith(path: string, passphrase: string) {
  const directory = await mkdtemp(join(work, "open-"));
  return openArchive(path, { passphrase }, directory, LIMITS);
}

async function longestPause<T>(work: () => Promise<T>) {
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 5);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  return longest;
}

test("an export sealed with the passphrase opens, and the scrypt of the passphrase does not stop the event loop", async () => {
  let opened: Awaited<ReturnType<typeof openWith>> | null = null;
  const pause = await longestPause(async () => {
    opened = await openWith(sealed, PASSPHRASE);
  });
  expect(opened).not.toBeNull();
  expect((opened as unknown as { manifest: ExportManifest }).manifest.exportId).toBe("exp_test");
  expect(pause).toBeLessThan(500);
});

test("a scrypt work factor above 18 is refused before deriving the key", async () => {
  const path = await withWorkFactor(20);
  const started = performance.now();
  const error = await openWith(path, PASSPHRASE).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ArchiveError);
  expect((error as Error).message).toContain("work factor");
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("a wrong passphrase and a malformed work factor are refused as unreadable", async () => {
  for (const [path, passphrase] of [
    [sealed, "not the passphrase"],
    [await withWorkFactor(0), PASSPHRASE],
    [await withWorkFactor(100), PASSPHRASE],
  ] as const) {
    const error = await openWith(path, passphrase).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ArchiveError);
    expect((error as Error).message).toContain("not an export of Marquekey");
  }
});
