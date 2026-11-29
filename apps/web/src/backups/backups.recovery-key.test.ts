import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { identityLine, keyFileOf, manifestKeyOf, newRecoveryKey } from "./backups.recovery-key.ts";

test("the browser derives the same manifest key as the server and reads the key back from its file", async () => {
  const key = await newRecoveryKey();
  assert.match(key.identity, /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{58}$/);
  assert.match(key.recipient, /^age1pq1[02-9ac-hj-np-z]+$/);
  assert.equal(key.recipient.length, 1959);
  assert.equal(
    await manifestKeyOf(key.identity),
    createHmac("sha256", key.identity).update("marquekey-instance-backup-manifest-key").digest("hex"),
  );
  const file = keyFileOf(key, "https://licenses.example.test", new Date("2026-10-28T00:00:00Z"));
  assert.equal(identityLine(file), key.identity);
  assert.equal(identityLine(key.identity.toLowerCase()), key.identity);
  assert.equal(identityLine("# nothing here"), null);
  const { generateX25519Identity } = await import("age-encryption");
  assert.equal(identityLine(await generateX25519Identity()), null);
});
