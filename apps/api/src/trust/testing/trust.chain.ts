import { expect } from "bun:test";
import { type RootSigner, rootSignerOf } from "@marquekey/root-signing";
import type { Harness } from "../../infra/testing.ts";
import { backupOf, type Setup } from "./trust.fixtures.ts";

export async function toChain(harness: Harness, setup: Setup): Promise<RootSigner> {
  const { file } = await backupOf(harness, setup);
  const moved = await harness.request(setup.owner, "POST", `${setup.path}/root/chain`, { file });
  expect(moved.status).toBe(200);
  return rootSignerOf(file);
}
