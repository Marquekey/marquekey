import { writeFile } from "node:fs/promises";
import { encodePublicKey, generateSigningKey, publicKeyFromJwk } from "@marquekey/format/sign";
import { randomId } from "./signer.ts";

async function seeded(): Promise<{ seed: string; publicKey: Uint8Array }> {
  const { seed, publicKey } = await generateSigningKey();
  return { seed, publicKey: publicKeyFromJwk({ kty: "AKP", alg: "mldsa65-ed25519", pub: publicKey }) };
}

export async function writeDevRoot(path: string): Promise<void> {
  const root = await seeded();
  const issuer = await seeded();
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      publicKey: encodePublicKey("dev", root.publicKey),
      privateKey: root.seed,
      issuer: { id: randomId("iss"), privateKey: issuer.seed },
    }),
  );
}
