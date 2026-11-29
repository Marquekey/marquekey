const MLDSA = { name: "ML-DSA-65" } as const;
const PUBLIC_KEY_BYTES = 1952;

type MldsaSubtle = {
  importKey(
    format: "raw-seed" | "raw-public",
    keyData: BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  exportKey(format: "raw-public", key: CryptoKey): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, keyUsages: KeyUsage[]): Promise<CryptoKey>;
  sign(algorithm: AlgorithmIdentifier, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer>;
  verify(algorithm: AlgorithmIdentifier, key: CryptoKey, signature: BufferSource, data: BufferSource): Promise<boolean>;
};

function subtleOf(subtle: SubtleCrypto): MldsaSubtle {
  return subtle as unknown as MldsaSubtle;
}

export async function isAvailable(subtle: SubtleCrypto = crypto.subtle): Promise<boolean> {
  try {
    await subtleOf(subtle).importKey("raw-public", new Uint8Array(PUBLIC_KEY_BYTES), MLDSA, false, ["verify"]);
    return true;
  } catch {
    return false;
  }
}

function signingKeyOf(seed: Uint8Array): Promise<CryptoKey> {
  return subtleOf(crypto.subtle).importKey("raw-seed", new Uint8Array(seed), MLDSA, false, ["sign"]);
}

export async function publicKeyOf(seed: Uint8Array): Promise<Uint8Array> {
  const subtle = subtleOf(crypto.subtle);
  const signingKey = await subtle.importKey("raw-seed", new Uint8Array(seed), MLDSA, true, ["sign"]);
  return new Uint8Array(await subtle.exportKey("raw-public", await subtle.getPublicKey(signingKey, ["verify"])));
}

export async function sign(seed: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtleOf(crypto.subtle).sign(MLDSA, await signingKeyOf(seed), new Uint8Array(message)));
}

export async function verify(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  try {
    const subtle = subtleOf(crypto.subtle);
    const key = await subtle.importKey("raw-public", new Uint8Array(publicKey), MLDSA, false, ["verify"]);
    return await subtle.verify(MLDSA, key, new Uint8Array(signature), new Uint8Array(message));
  } catch {
    return false;
  }
}
