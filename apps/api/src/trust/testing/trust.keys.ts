import type { SeededRandom } from "@marquekey/db/testing/fixtures";
import { COMPOSITE_BYTES, publicKeyOf, publicKeyToJwk } from "@marquekey/format/sign";

export async function fixtureKeyPair(random: SeededRandom) {
  const privateKey = random.bytes(COMPOSITE_BYTES.seed).toString("base64url");
  const publicKey = await publicKeyOf(privateKey);
  return { privateKey, jwk: publicKeyToJwk(new Uint8Array(Buffer.from(publicKey, "base64url"))) };
}
