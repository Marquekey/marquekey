import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PAGE = fileURLToPath(new URL("../content/security/post-quantum.md", import.meta.url));

const BLOCKERS = [
  "Signatures of releases, images, the installer, the CLI, the relay and the provenance of npm packages",
  "Public TLS certificates",
  "Key management services and HSMs without ML-DSA-65",
  "Verification in browsers without ML-DSA in WebCrypto",
  "Go in FIPS 140-3 mode (`GOFIPS140=v1.0.0`)",
  "Node linked to a system OpenSSL older than 3.5",
  "The Python SDK on systems with OpenSSL older than 3.5",
  "Outgoing TLS to third parties: Stripe, SMTP, S3, HubSpot and the webhook endpoints you configure",
  "Passkeys, single sign-on and social login",
  "A proxy of yours that inspects TLS in front of the server",
];

function blockedRows(): string[] {
  const text = readFileSync(PAGE, "utf8");
  const section = text.split("## Blocked by third parties")[1]?.split(/\n## /)[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) => (line.split("|")[1] ?? "").trim());
}

test("the post-quantum page has one row per blocker of the spec", () => {
  assert.deepEqual(blockedRows(), BLOCKERS);
});
