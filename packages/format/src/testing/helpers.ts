import { generateSigningKey } from "../composite.ts";
import { decodeBase64url } from "../encoding.ts";
import { FormatError } from "../verifier-errors.ts";

export async function codeOf(run: () => unknown): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    return error instanceof FormatError ? error.code : String(error);
  }
}

export async function generateKey(): Promise<{ privateKey: string; publicKey: Uint8Array<ArrayBuffer> }> {
  const { seed, publicKey } = await generateSigningKey();
  return { privateKey: seed, publicKey: new Uint8Array(decodeBase64url(publicKey)) };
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
