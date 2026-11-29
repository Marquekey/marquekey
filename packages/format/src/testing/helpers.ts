import { FormatError } from "../verifier-errors.ts";

export async function codeOf(run: () => unknown): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    return error instanceof FormatError ? error.code : String(error);
  }
}

export async function generateKey(): Promise<{ privateKey: CryptoKey; publicKey: Uint8Array<ArrayBuffer> }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { privateKey: pair.privateKey, publicKey };
}

export function hex(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "hex"));
}

export function scalarOf(signature: Uint8Array): bigint {
  return [...signature.subarray(32)].reverse().reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

export function withScalar(signature: Uint8Array, scalar: bigint): Uint8Array {
  const out = new Uint8Array(signature);
  let rest = scalar;
  for (let index = 32; index < 64; index++) {
    out[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

export function withR(signature: Uint8Array, r: Uint8Array): Uint8Array {
  const out = new Uint8Array(signature);
  out.set(r, 0);
  return out;
}
