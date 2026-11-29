import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseBundle } from "@marquekey/format/sign";
import { writeDevRoot } from "../testing/dev-root.ts";
import { PRODUCT, START } from "../testing/fixtures.ts";
import { failureOf } from "../testing/harness.ts";
import { devBundle, devPublicKey, memoryStorage } from "./index.ts";

const CLOCK = START * 1000;
const INSTANCE = "A".repeat(43);
let dir = "";
let rootFile = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "marquekey-dev-"));
  rootFile = join(dir, "dev-root.json");
  await writeDevRoot(rootFile);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("@marquekey/sdk/dev signs with the local development root (02 5.15)", () => {
  test("the public key is the one of the root file and the bundle has the three parts of a license", async () => {
    expect(await devPublicKey({ rootFile })).toStartWith("mk_pub_dev_");
    const bundle = await devBundle({ product: PRODUCT, instance: INSTANCE, rootFile, clock: () => CLOCK });
    const parts = parseBundle(bundle, "license+jwt");
    expect([parts.leafTyp, parts.certificate.split(".").length, parts.leaf.split(".").length]).toEqual([
      "license+jwt",
      3,
      3,
    ]);
  });

  test("a missing or damaged root file and a life over 30 days are invalid_config", async () => {
    const damaged = join(dir, "damaged.json");
    await writeFile(damaged, "{");
    for (const file of [join(dir, "missing.json"), damaged]) {
      expect((await failureOf(() => devPublicKey({ rootFile: file }))).code).toBe("invalid_config");
    }
    const tooLong = new Date(CLOCK + 31 * 86_400_000);
    const options = { product: PRODUCT, instance: INSTANCE, rootFile, expiresAt: tooLong, clock: () => CLOCK };
    expect((await failureOf(() => devBundle(options))).code).toBe("invalid_config");
  });

  test("memoryStorage is the SDK one", async () => {
    const storage = memoryStorage();
    await storage.write({ version: 1, data: "{}" });
    expect(await storage.read()).toEqual({ version: 1, data: "{}" });
  });
});
