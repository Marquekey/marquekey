import { writeFile } from "node:fs/promises";
import { encodePublicKey } from "@marquekey/format/sign";
import { randomId } from "./signer.ts";

const PKCS8_PREFIX = Uint8Array.of(
  0x30,
  0x2e,
  0x02,
  0x01,
  0x00,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x04,
  0x22,
  0x04,
  0x20,
);

async function seeded(): Promise<{ seed: string; publicKey: Uint8Array }> {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    new Uint8Array([...PKCS8_PREFIX, ...seed]),
    { name: "Ed25519" },
    true,
    ["sign"],
  );
  const { x } = await crypto.subtle.exportKey("jwk", key);
  return {
    seed: Buffer.from(seed).toString("base64url"),
    publicKey: new Uint8Array(Buffer.from(x ?? "", "base64url")),
  };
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
