import { encodePublicKey } from "@marquekey/format/sign";
import { Marquekey } from "@marquekey/sdk";

async function publicKey(mode: "test" | "dev"): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return encodePublicKey(mode, new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
}

const warnings: string[] = [];
const warn = console.warn;
console.warn = (message: unknown) => warnings.push(String(message));
await Marquekey.load({
  product: "prod_build",
  publicKey: await publicKey("test"),
  devPublicKey: await publicKey("dev"),
  storage: Marquekey.memoryStorage(),
  autoRefresh: false,
});
console.warn = warn;
console.log(warnings.some((warning) => warning.includes("dev_root_ignored")) ? "default" : "dev-root");
