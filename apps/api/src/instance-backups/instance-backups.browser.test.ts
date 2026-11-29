import { expect, test } from "bun:test";
import { checkManifest, manifestKeyOf } from "../../../web/src/backups/backups.recovery-key.ts";
import { generateAgeIdentity } from "./instance-backups.age.ts";
import { manifestKeyFrom, signManifest } from "./instance-backups.manifest.ts";

test("the browser derives the server's manifest key and checks a manifest the server signed", async () => {
  const key = await generateAgeIdentity();
  expect(await manifestKeyOf(key.identity)).toBe(manifestKeyFrom(key.identity));
  const manifest = signManifest(manifestKeyFrom(key.identity), {
    formatVersion: 1,
    kind: "marquekey-instance",
    backupId: "bkp_browser",
    version: "1.2.3",
    createdAt: "2026-10-20T03:00:00.000Z",
    recipient: key.recipient,
    files: {
      "postgres.dump.age": { sizeBytes: 10, sha256: "a".repeat(64) },
      "secrets.age": { sizeBytes: 20, sha256: "b".repeat(64) },
    },
  });
  expect(await checkManifest(key.identity, manifest)).toEqual({
    isValid: true,
    backupId: "bkp_browser",
    createdAt: "2026-10-20T03:00:00.000Z",
  });
  const other = await generateAgeIdentity();
  expect(await checkManifest(other.identity, manifest)).toEqual({ isValid: false });
  expect(await checkManifest(key.identity, manifest.replace("1.2.3", "1.2.4"))).toEqual({ isValid: false });
  expect(await checkManifest(key.identity, "not json")).toEqual({ isValid: false });
});
