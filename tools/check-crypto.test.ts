import assert from "node:assert/strict";
import { test } from "node:test";
import { findCryptoViolations, findUnusedAllowances, isCheckedFile, Q4_FILES, RULES } from "./check-crypto.ts";

const ruleNamed = (start: string): string => {
  const rule = RULES.find((candidate) => candidate.name.startsWith(start));
  assert.ok(rule, `a rule starts with ${start}`);
  return rule.name;
};

test("one case of each rule put on purpose fails", () => {
  const cases: [string, string, string][] = [
    [
      "apps/api/src/releases/releases.verify.ts",
      'await crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);',
      "Ed25519",
    ],
    ["apps/relay/sign.go", 'import "crypto/ed25519"', "Ed25519"],
    ["apps/api/src/agents/agents.keys.ts", 'const pair = generateKeyPairSync("ed25519");', "Ed25519"],
    ["apps/api/src/releases/releases.sign.ts", "const signature = sign(null, manifest, privateKey);", "Ed25519"],
    ["apps/api/src/backups/backups.keys.ts", "const identity = await generateX25519Identity();", "X25519"],
    ["apps/relay/backup.go", "age.ParseX25519Recipient(recipient)", "X25519"],
    ["apps/web/src/data/data.recipient.ts", "const RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;", "classic age"],
    [
      "apps/api/src/users/users.service.ts",
      'import { symmetricEncrypt } from "better-auth/crypto";',
      "symmetricEncrypt",
    ],
    [
      "apps/api/src/sessions/sessions.test.ts",
      'import { symmetricEncrypt } from "better-auth/crypto";',
      "symmetricEncrypt",
    ],
    ["apps/api/src/sessions/testing/sessions.fixtures.ts", "await symmetricEncrypt({ key, data })", "symmetricEncrypt"],
    ["apps/api/src/sessions/sessions.service.ts", "await symmetricDecrypt({ key, data })", "symmetricDecrypt"],
    ["apps/api/src/sessions/sessions.read.test.ts", "await symmetricDecrypt({ key, data })", "symmetricDecrypt"],
    ["packages/format/src/jws.ts", 'const LEGACY = "EdDSA";', "EdDSA"],
    [
      "packages/sdk-ts/src/state.ts",
      'await crypto.subtle.importKey("raw-seed", seed, { name: "ML-DSA-65" }, true, ["sign"]);',
      "ML-DSA",
    ],
    ["packages/sdk-go/state.go", 'import "crypto/mldsa"', "ML-DSA"],
    ["apps/api/src/backups/backups.seal.ts", 'import { gcm } from "@noble/ciphers/aes.js";', "another"],
    ["apps/relay/config.go", 'import "golang.org/x/crypto/nacl/box"', "another"],
    [
      "apps/api/src/certificates/certificates.acme.ts",
      'const ECDSA = { name: "ECDSA", namedCurve: "P-256" };',
      "ECDSA P-256",
    ],
    ["apps/root/src/certificates/certificates.routes.ts", "const JWS_MAX_BYTES = 65_536;", "JWS or bundle size"],
    ["apps/api/src/license/license.schemas.ts", "const cap = 294_928;", "JWS or bundle size"],
    ["apps/api/src/trust/trust.routes.ts", "z.string().max(96 * 1024)", "JWS or bundle size"],
    ["apps/api/src/portal/portal.routes.ts", "z.string().min(1).max(65_536)", "64 KiB or 192 KiB"],
    ["packages/sdk-go/http.go", "bundleBytes = 192 << 10", "64 KiB or 192 KiB"],
    ["apps/cli/internal/api/openapi.json", '{ "maxLength": 65536 }', "64 KiB or 192 KiB"],
  ];
  for (const [file, source, rule] of cases) {
    assert.ok(
      findCryptoViolations({ [file]: source }).includes(`${file}: ${ruleNamed(rule)}`),
      `${file} breaks "${rule}"`,
    );
  }
  const covered = new Set(cases.map(([, , rule]) => ruleNamed(rule)));
  assert.deepEqual(
    RULES.map((rule) => rule.name).filter((name) => !covered.has(name)),
    [],
  );
});

test("the allowed files, the tests and testing/ for the Ed25519 and X25519 rules, and the composite forms pass", () => {
  assert.deepEqual(
    findCryptoViolations({
      "packages/format/src/composite.ts": 'subtle.sign({ name: "Ed25519" }, key, bytes)',
      "packages/sdk-go/format/composite.go": 'import (\n\t"crypto/ed25519"\n\t"crypto/mldsa"\n)',
      "packages/sdk-go/format/keys.go": "return ed25519.Verify(ed25519.PublicKey(publicKey), message, signature)",
      "apps/api/src/enterprise/kms/kms.providers.ts": 'const ED25519_SPKI_PREFIX = "302a300506032b6570032100";',
      "apps/api/src/two-factors/two-factors.service.ts": "await symmetricDecrypt({ key, data })",
      "apps/api/src/infra/testing.ts": "await symmetricEncrypt({ key, data: totpSecret })",
      "apps/api/src/enterprise/sso/sso.oidc.ts": '"ES256", "EdDSA", "Ed25519",',
      "apps/api/src/cloud-data/cloud-data.archive.ts": 'import { chacha20poly1305 } from "@noble/ciphers/chacha.js";',
      "packages/format/src/mldsa.browser.ts": 'await import("@noble/post-quantum/ml-dsa.js")',
      "packages/format/src/limits.ts": "jwsBytes: 98_304, bundleBytes: 294_928,",
      "packages/sdk-go/format/grammar.go": "limitJWSBytes = 98304",
      "apps/api/src/instance-backups/instance-backups.age.ts": "const RECIPIENT = /^age1pq1[02-9ac-hj-np-z]+$/;",
      "apps/api/src/trust/trust.schemas.ts": "export const JWS_MAX_BYTES = FORMAT_LIMITS.jwsBytes;",
      "apps/api/src/enterprise/kms/kms.providers.test.ts": 'const ed25519 = generateKeyPairSync("ed25519");',
      "packages/db/src/testing/fixtures.ts": 'const prefix = "302e020100300506032b657004220420";',
      "packages/sdk-go/format/keys_test.go": "ed25519.Sign(key, message)",
      "apps/api/src/instance-backups/instance-backups.test.ts": 'expect(parse("AGE-SECRET-KEY-1QQQ")).toThrow()',
      "apps/api/src/infra/outbound-http.test-ca.ts": 'const ECDSA = { name: "ECDSA", namedCurve: "P-256" };',
      "packages/format/src/verifier-errors.test.ts": "jwsBytes: 96 * 1024,",
      "apps/api/src/infra/outbound-http.ts": "hextets[6] = Math.floor(tail / 65_536);",
    }),
    [],
  );
});

test("testing/ of a published package is code the vendor receives and is not exempt", () => {
  for (const file of ["packages/sdk-ts/src/testing/signer.ts", "packages/format/src/testing/keys.ts"]) {
    assert.deepEqual(findCryptoViolations({ [file]: 'subtle.sign({ name: "Ed25519" }, key, bytes)' }), [
      `${file}: ${ruleNamed("Ed25519")}`,
    ]);
  }
  assert.deepEqual(findCryptoViolations({ "packages/sdk-ts/src/signer.test.ts": '{ name: "Ed25519" }' }), []);
});

test("an allowance that no longer matches its rule or whose file is gone fails", () => {
  const unused = findUnusedAllowances({ "packages/format/src/composite.ts": "export const nothing = 1;" });
  assert.ok(
    unused.includes(
      `packages/format/src/composite.ts: allowed for "${ruleNamed("Ed25519")}" but it no longer needs it`,
    ),
  );
  assert.ok(unused.some((entry) => entry.startsWith("apps/api/src/infra/testing.ts: allowed for")));
});

test("only TS, Go and Python sources of apps, packages and tools and the generated files of row Q4 are checked", () => {
  assert.equal(isCheckedFile("apps/api/src/instance-backups/instance-backups.age.ts"), true);
  assert.equal(isCheckedFile("apps/relay/batch.go"), true);
  assert.equal(isCheckedFile("packages/sdk-py/src/marquekey/format/grammar.py"), true);
  for (const file of Q4_FILES) {
    assert.equal(isCheckedFile(file), true, file);
  }
  assert.equal(isCheckedFile("apps/docs/content/security/post-quantum.md"), false);
  assert.equal(isCheckedFile("packages/format/vectors/v1/composite/valid.json"), false);
  assert.equal(isCheckedFile("packages/format/SPEC.md"), false);
  assert.equal(isCheckedFile("apps/web/node_modules/x/index.ts"), false);
  assert.equal(isCheckedFile("tools/check-crypto.ts"), false);
});
