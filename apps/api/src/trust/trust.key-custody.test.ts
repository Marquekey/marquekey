import { expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";

const SOURCE_ROOT = new URL("../", import.meta.url);
const KEY_OWNERS = ["trust/", "enterprise/kms/"];
const INSTANCE_KEY_SEEDS = new Set(["licenses/licenses.seed.ts"]);
const PRIVATE_KEY_IMPORTS: Record<string, readonly string[]> = {
  "@marquekey/root-signing": ["generateKeyPair", "newRootKey", "rootSignerOf"],
  "trust/trust.service.ts": ["openRoot", "openRootRow", "sealedSigningKey", "issuerSigningKey"],
};

function isFixture(file: string): boolean {
  return (
    file.endsWith(".test.ts") ||
    file.endsWith(".test-lab.ts") ||
    file.endsWith(".isolation.ts") ||
    file.includes("/testing/") ||
    file.startsWith("testing/") ||
    file === "infra/testing.ts"
  );
}

function importedNames(source: string, module: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    if ((match[2] ?? "").endsWith(module)) {
      names.push(...(match[1] ?? "").split(",").map((name) => name.trim().replace(/^type\s+/, "")));
    }
  }
  return names;
}

test("private keys of roots and issuers are generated, sealed and opened only in trust and the KMS layer", async () => {
  const files = (await readdir(SOURCE_ROOT, { recursive: true })).filter(
    (file) =>
      file.endsWith(".ts") &&
      !isFixture(file) &&
      !INSTANCE_KEY_SEEDS.has(file) &&
      !KEY_OWNERS.some((owner) => file.startsWith(owner)),
  );
  const outside: string[] = [];
  for (const file of files) {
    const source = await readFile(new URL(file, SOURCE_ROOT), "utf8");
    for (const [module, names] of Object.entries(PRIVATE_KEY_IMPORTS)) {
      const used = importedNames(source, module).filter((name) => names.includes(name));
      outside.push(...used.map((name) => `${file}: ${name}`));
    }
    if (/sealFor\([^)]*privateKey/.test(source)) {
      outside.push(`${file}: sealFor(privateKey)`);
    }
  }
  expect(outside).toEqual([]);
});
