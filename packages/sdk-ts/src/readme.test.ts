import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { FakeServer, TestSigner } from "./testing/index.ts";

const README = new URL("../README.md", import.meta.url);

function publicNamesOf(value: object): string[] {
  const own = Object.keys(value);
  const prototype = Object.getOwnPropertyNames(Object.getPrototypeOf(value)).filter((name) => name !== "constructor");
  return [...new Set([...own, ...prototype])].sort();
}

describe("the README of the testing kit", () => {
  test("names every public member of FakeServer and TestSigner", async () => {
    const readme = await readFile(README, "utf8");
    const server = await FakeServer.start({ product: "prod_acme" });
    const signer = await TestSigner.create({ product: "prod_acme" });
    try {
      const missing = [...publicNamesOf(server), ...publicNamesOf(signer)].filter(
        (name) => !readme.includes(`\`${name}\``) && !readme.includes(`\`${name}(`),
      );
      expect(missing).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
