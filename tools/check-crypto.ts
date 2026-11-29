import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { listFiles, repositoryRoot } from "./files.ts";

export interface CryptoRule {
  name: string;
  pattern: RegExp;
  appliesTo: RegExp;
  allowedIn: Readonly<Record<string, string>>;
  isAllowedInTests: boolean;
}

const SCOPE = /^(apps|packages|tools)\//;
const SOURCE_FILE = /\.(ts|tsx|go|py)$/;
const TEST_FILE = /(\.test\.tsx?|\.test-[a-z-]+\.tsx?|_test\.go)$/;
const TESTING_FOLDER = /(^|\/)testing\//;
const PUBLISHED_PACKAGE = /^packages\/(sdk-[a-z]+|format)\//;
const IGNORED_PATHS = [/(^|\/)node_modules\//, /(^|\/)dist\//, /(^|\/)vendor\//];
const OWN_FILES = new Set(["tools/check-crypto.ts", "tools/check-crypto.test.ts"]);
const TS_OR_GO = /\.(ts|tsx|go)$/;
const TS = /\.tsx?$/;

const SIZE_LIMIT_HOMES = {
  "packages/format/src/limits.ts": "PQ 6.9 and S13: FORMAT_LIMITS",
  "packages/contracts/src/instance/common.ts": "PQ S13: contracts keep their constants, tied by contracts.test.ts",
  "packages/sdk-go/format/grammar.go": "PQ 6.9 and S13: the constants of grammar.go",
  "packages/sdk-py/src/marquekey/format/grammar.py": "PQ 6.9 and S13: the constants of grammar.py",
} as const;

export const Q4_FILES = [
  "packages/contracts/src/instance/common.ts",
  "apps/api/src/trials/trials.routes.ts",
  "apps/api/src/portal/portal.routes.ts",
  "apps/api/src/enterprise/resellers/resellers.schemas.ts",
  "apps/api/src/enterprise/distribution/distribution.schemas.ts",
  "apps/api/src/trust/trust.schemas.ts",
  "apps/api/src/enterprise/airgap/airgap.service.ts",
  "apps/api/src/license/license.routes.ts",
  "apps/api/src/enterprise/emission-reports/emission-reports.schemas.ts",
  "apps/api/src/app.ts",
  "packages/sdk-go/http.go",
  "packages/sdk-go/format/grammar.go",
  "packages/sdk-py/src/marquekey/format/grammar.py",
  "packages/contracts/src/public/__snapshots__/productPackage.v1.json",
  "apps/cli/internal/api/openapi.json",
] as const;

const Q4_DATA_FILES = new Set<string>(Q4_FILES.filter((file) => file.endsWith(".json")));

function exactly(files: readonly string[]): RegExp {
  return new RegExp(`^(${files.map((file) => file.replaceAll(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})$`);
}

export const RULES: CryptoRule[] = [
  {
    name: "Ed25519 outside the composite module (PQ 20, test 1)",
    pattern:
      /["'`]Ed25519["'`]|generateKeyPair(Sync)?\(\s*["'`]ed25519["'`]|asymmetricKeyType\s*:\s*["'`]ed25519["'`]|\b(sign|verify)\w*\(\s*null\s*,|2b6570|"crypto\/ed25519"|"golang\.org\/x\/crypto\/ed25519"|\bed25519\.(Sign|Verify|NewKeyFromSeed|GenerateKey)\(/,
    appliesTo: TS_OR_GO,
    allowedIn: {
      "packages/format/src/composite.ts": "PQ 6.11: the Ed25519 half of the TS composite module",
      "packages/sdk-go/format/composite.go": "PQ 6.11: the Ed25519 half of the Go composite module",
      "packages/sdk-go/format/keys.go": "PQ 20 test 1: internal strict-point precheck of keys.go",
      "apps/api/src/enterprise/kms/kms.providers.ts": "PQ 7.4: asks the provider for the Ed25519 half",
      "apps/api/src/infra/runtime/pkcs11.worker.ts": "PQ 7.4: asks the token for the Ed25519 half",
      "packages/format/tools/vectors.composite.ts": "PQ 6.10: generator of the composite vectors",
      "packages/format/tools/vectors.signer.ts": "PQ 6.10: signer of the vector generators",
      "packages/format/tools/vectors.bundle-cases.ts": "PQ 6.10: negative vector signed with Ed25519 alone",
      "packages/format/tools/differential.corpus.ts": "PQ 6.10 and test 18: differential corpus",
      "apps/api/src/enterprise/sso/sso.oidc.ts": "PQ 20 test 1 and T3: algorithm list of a third-party IdP",
    },
    isAllowedInTests: true,
  },
  {
    name: "X25519 key or classic age identity (use the hybrid age of PQ 9)",
    pattern:
      /\bgenerateX25519Identity\b|\b(Parse|Generate)X25519(Identity|Recipient)\b|generateKeyPair(Sync)?\(\s*["'`]x25519["'`]|["'`]X25519["'`]|"crypto\/ecdh"/,
    appliesTo: TS_OR_GO,
    allowedIn: {},
    isAllowedInTests: true,
  },
  {
    name: "classic age recipient or identity without pq1 (PQ 9.1)",
    pattern: /age1\[|["'`]age1["'`]|AGE-SECRET-KEY-1/,
    appliesTo: TS_OR_GO,
    allowedIn: {
      "apps/api/src/instance-backups/instance-backups.age.ts":
        "PQ 9.1: recognizes a classic key to answer wrong_recovery_key with the post-quantum next step",
    },
    isAllowedInTests: true,
  },
  {
    name: "symmetricEncrypt of the auth library (use SecretBox; only to seed the TOTP secret, H3)",
    pattern: /\bsymmetricEncrypt\b/,
    appliesTo: TS,
    allowedIn: {
      "apps/api/src/infra/testing.ts": "PQ H3 and 10.1: seeds the TOTP secret",
      "packages/db/src/seed.dev.ts": "PQ H3 and 10.1: seeds the TOTP secret",
    },
    isAllowedInTests: false,
  },
  {
    name: "symmetricDecrypt of the auth library (only the read of the TOTP secret, H3)",
    pattern: /\bsymmetricDecrypt\b/,
    appliesTo: TS,
    allowedIn: {
      "apps/api/src/two-factors/two-factors.service.ts": "PQ H3 and 10.1: reads the TOTP secret",
      "packages/db/src/seed.dev.test.ts": "PQ H3 and 10.1: reads the TOTP secret that seed.dev.ts seeded",
    },
    isAllowedInTests: false,
  },
  {
    name: "EdDSA outside the negative vectors (PQ 20, test 1)",
    pattern: /\bEdDSA\b/,
    appliesTo: TS_OR_GO,
    allowedIn: {
      "packages/format/tools/vectors.composite.ts": "PQ 6.10: negative vector with alg EdDSA",
      "packages/format/tools/vectors.bundle-cases.ts": "PQ 6.10: negative vector signed under alg EdDSA",
      "packages/format/tools/differential.json.ts": "PQ 6.10 and test 18: mutation to alg EdDSA",
      "apps/api/src/enterprise/sso/sso.oidc.ts": "PQ 20 test 1 and T3: algorithm list of a third-party IdP",
    },
    isAllowedInTests: true,
  },
  {
    name: "ML-DSA outside #mldsa and the composite modules (PQ S8, 6.11)",
    pattern: /["'`]ML-DSA-65["'`]|@noble\/post-quantum|"crypto\/mldsa"/,
    appliesTo: TS_OR_GO,
    allowedIn: {
      "packages/format/src/mldsa.webcrypto.ts": "PQ 6.11: default variant of #mldsa",
      "packages/format/src/mldsa.browser.ts": "PQ S8 and 6.11: browser variant of #mldsa",
      "packages/sdk-go/format/composite.go": "PQ 6.11: the ML-DSA half of the Go composite module",
      "packages/format/tools/vectors.composite.ts": "PQ 6.10: deterministic ML-DSA of the vector generators",
      "packages/format/tools/vectors.signer.ts": "PQ 6.10: deterministic ML-DSA of the vector generators",
      "packages/sdk-ts/src/testing/browser-check.ts": "PQ test 18: browser test page, not exported by ./testing",
      "packages/sdk-ts/src/testing/without-mldsa.ts": "PQ test 16: Node test preload, not exported by ./testing",
    },
    isAllowedInTests: true,
  },
  {
    name: "another cryptographic library (PQ U1 and S12)",
    pattern:
      /["'`](tweetnacl|libsodium(-wrappers)?|@stablelib\/[\w-]+|node-forge|elliptic|jose|@noble\/(ciphers|curves|hashes|ed25519|ed448|secp256k1)[\w./-]*)["'`]|"golang\.org\/x\/crypto[\w/]*"|"filippo\.io\/[\w./-]+"/,
    appliesTo: TS_OR_GO,
    allowedIn: {
      "apps/api/src/cloud-data/cloud-data.archive.ts": "PQ S11 and 4: opens the scrypt stanza of age",
    },
    isAllowedInTests: true,
  },
  {
    name: "ECDSA P-256 or ES256 (ACME is P-384, H5)",
    pattern: /["'`](P-256|ES256)["'`]|prime256v1|secp256r1/,
    appliesTo: TS_OR_GO,
    allowedIn: {
      "apps/api/src/enterprise/sso/sso.oidc.ts": "PQ T3: algorithm list of a third-party IdP",
    },
    isAllowedInTests: true,
  },
  {
    name: "JWS or bundle size outside FORMAT_LIMITS and grammar (row Q4, PQ 6.9)",
    pattern:
      /\b(98_?304|294_?928|196_?608)\b|\b(96|192)\s*(\*\s*1024|<<\s*10)\b|\b(?=\w*(jws|bundle))(?=\w*(byte|max|limit|size|length|char))\w+\s*[:=]\s*\d/i,
    appliesTo: SOURCE_FILE,
    allowedIn: SIZE_LIMIT_HOMES,
    isAllowedInTests: true,
  },
  {
    name: "64 KiB or 192 KiB cap left in a file of row Q4 (PQ 6.9, 12.4)",
    pattern: /\b(65_?536|196_?608)\b|\b(64|192)\s*(\*\s*1024|<<\s*10)\b|\b1\s*<<\s*16\b/,
    appliesTo: exactly(Q4_FILES),
    allowedIn: {},
    isAllowedInTests: false,
  },
];

export function isCheckedFile(file: string): boolean {
  if (OWN_FILES.has(file) || !SCOPE.test(file) || IGNORED_PATHS.some((pattern) => pattern.test(file))) {
    return false;
  }
  return SOURCE_FILE.test(file) || Q4_DATA_FILES.has(file);
}

function isTestCode(file: string): boolean {
  return TEST_FILE.test(file) || (TESTING_FOLDER.test(file) && !PUBLISHED_PACKAGE.test(file));
}

export function findCryptoViolations(sources: Record<string, string>, rules: CryptoRule[] = RULES): string[] {
  const found: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    const isTest = isTestCode(file);
    for (const rule of rules) {
      const isExempt = Object.hasOwn(rule.allowedIn, file) || (isTest && rule.isAllowedInTests);
      if (rule.appliesTo.test(file) && !isExempt && rule.pattern.test(source)) {
        found.push(`${file}: ${rule.name}`);
      }
    }
  }
  return found;
}

export function findUnusedAllowances(sources: Record<string, string>, rules: CryptoRule[] = RULES): string[] {
  return rules.flatMap((rule) =>
    Object.keys(rule.allowedIn)
      .filter((file) => {
        const source = sources[file];
        return source === undefined || !rule.pattern.test(source);
      })
      .map((file) => `${file}: allowed for "${rule.name}" but it no longer needs it`),
  );
}

function trackedFiles(root: string): string[] {
  if (!existsSync(join(root, ".git"))) {
    return listFiles(root);
  }
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { root: { type: "string", default: repositoryRoot() } } });
  const root = values.root;
  const files = trackedFiles(root).filter(isCheckedFile);
  const sources = Object.fromEntries(files.map((file) => [file, readFileSync(join(root, file), "utf8")]));
  const found = [...findCryptoViolations(sources), ...findUnusedAllowances(sources)];
  if (found.length > 0) {
    console.error("These files break the closed lists of cryptographic mechanisms (spec PQ, test 1 and row Q4):");
    for (const violation of found) {
      console.error(`  ${violation}`);
    }
    process.exit(1);
  }
}
