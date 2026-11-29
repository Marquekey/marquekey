import { createHash } from "node:crypto";
import type { SeededRandom } from "./fixtures.ts";

export function fixtureHash(random: SeededRandom): string {
  return createHash("sha256").update(random.bytes(32)).digest("hex");
}

export function fixtureSealed(random: SeededRandom): string {
  return `v1.${random.bytes(12).toString("base64url")}.${random.bytes(48).toString("base64url")}`;
}

export function fixtureSlug(random: SeededRandom, prefix: string): string {
  return `${prefix}-${random.bytes(4).toString("hex")}`;
}
