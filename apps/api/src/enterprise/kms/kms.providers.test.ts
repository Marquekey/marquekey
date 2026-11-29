import { expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign as signMessage } from "node:crypto";
import { signComposite, verifyComposite } from "@marquekey/format/sign";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { externalMu } from "./kms.providers.ts";

test("a signature made from the external mu of the prefixed message verifies as pure ML-DSA-65 in the composite", async () => {
  const { publicKey, secretKey } = ml_dsa65.keygen(randomBytes(32));
  const ed25519 = generateKeyPairSync("ed25519");
  const ed25519Key = ed25519.publicKey.export({ format: "jwk" }).x ?? "";
  const composite = Buffer.concat([publicKey, Buffer.from(ed25519Key, "base64url")]).toString("base64url");
  const message = new Uint8Array(randomBytes(70_000));
  const signature = await signComposite(
    async (prefixed) => ({
      mldsa: ml_dsa65.internal.sign(externalMu(publicKey, prefixed), secretKey, { externalMu: true }),
      ed25519: new Uint8Array(signMessage(null, prefixed, ed25519.privateKey)),
    }),
    "key-proof:v1",
    message,
  );
  await verifyComposite(composite, "key-proof:v1", message, signature);
  await expect(verifyComposite(composite, "jws:v1", message, signature)).rejects.toThrow();
});

test("the external mu depends on the public key and on every byte of the message", () => {
  const first = ml_dsa65.keygen(randomBytes(32)).publicKey;
  const second = ml_dsa65.keygen(randomBytes(32)).publicKey;
  const message = new Uint8Array([1, 2, 3]);
  expect(externalMu(first, message)).toHaveLength(64);
  expect(externalMu(first, message)).toEqual(externalMu(first, new Uint8Array([1, 2, 3])));
  expect(externalMu(first, message)).not.toEqual(externalMu(second, message));
  expect(externalMu(first, message)).not.toEqual(externalMu(first, new Uint8Array([1, 2, 4])));
});
