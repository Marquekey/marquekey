import * as webcrypto from "./mldsa.webcrypto.ts";

interface MldsaBackend {
  publicKeyOf(seed: Uint8Array): Promise<Uint8Array>;
  sign(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array>;
  verify(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean>;
}

async function nobleDsa() {
  const { ml_dsa65 } = await import("@noble/post-quantum/ml-dsa.js");
  return ml_dsa65;
}

export const nobleMldsa: MldsaBackend = {
  async publicKeyOf(seed) {
    return (await nobleDsa()).keygen(new Uint8Array(seed)).publicKey;
  },
  async sign(seed, message) {
    const dsa = await nobleDsa();
    return dsa.sign(new Uint8Array(message), dsa.keygen(new Uint8Array(seed)).secretKey);
  },
  async verify(publicKey, signature, message) {
    const dsa = await nobleDsa();
    try {
      return dsa.verify(new Uint8Array(signature), new Uint8Array(message), new Uint8Array(publicKey));
    } catch {
      return false;
    }
  },
};

let selected: Promise<MldsaBackend> | undefined;

function backend(): Promise<MldsaBackend> {
  selected ??= webcrypto.isAvailable().then((hasWebCrypto) => (hasWebCrypto ? webcrypto : nobleMldsa));
  return selected;
}

export async function isAvailable(): Promise<boolean> {
  return true;
}

export async function publicKeyOf(seed: Uint8Array): Promise<Uint8Array> {
  return (await backend()).publicKeyOf(seed);
}

export async function sign(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  return (await backend()).sign(seed, message);
}

export async function verify(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  return (await backend()).verify(publicKey, signature, message);
}
