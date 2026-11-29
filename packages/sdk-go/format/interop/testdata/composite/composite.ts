import { Buffer } from "node:buffer";
import process from "node:process";
import { publicKeyOf, type SignatureDomain, sign, verify } from "../../../../../format/src/composite.ts";
import { FormatError } from "../../../../../format/src/verifier-errors.ts";

type SignInput = { seed?: string; entries: { id: string; domain: string; message: string }[] };
type VerifyInput = { vectors: { id: string; publicKey: string; domain: string; message: string; signature: string }[] };

function decode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    return null;
  }
  const data = new Uint8Array(Buffer.from(text, "base64url"));
  return Buffer.from(data).toString("base64url") === text ? data : null;
}

async function signEntries(input: SignInput) {
  const seed = input.seed ?? Buffer.from(crypto.getRandomValues(new Uint8Array(64))).toString("base64url");
  const publicKey = await publicKeyOf(seed);
  const vectors = [];
  for (const entry of input.entries) {
    const message = decode(entry.message);
    if (!message) {
      throw new Error(`${entry.id}: message is not base64url`);
    }
    const signature = await sign(seed, entry.domain as SignatureDomain, message);
    vectors.push({ id: entry.id, publicKey, domain: entry.domain, message: entry.message, signature });
  }
  return { vectors };
}

async function verifyOne(vector: VerifyInput["vectors"][number]): Promise<string> {
  const message = decode(vector.message);
  if (!message) {
    return "malformed";
  }
  try {
    await verify(vector.publicKey, vector.domain as SignatureDomain, message, vector.signature);
    return "valid";
  } catch (error) {
    if (error instanceof FormatError) {
      return error.code;
    }
    throw error;
  }
}

async function verifyVectors(input: VerifyInput) {
  const results: Record<string, string> = {};
  for (const vector of input.vectors) {
    results[vector.id] = await verifyOne(vector);
  }
  return { results };
}

const command = process.argv[2];
const chunks: Buffer[] = [];
for await (const chunk of process.stdin) {
  chunks.push(chunk);
}
const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const commands: Record<string, (input: never) => Promise<unknown>> = { sign: signEntries, verify: verifyVectors };
const run = commands[command ?? ""];
if (!run) {
  throw new Error(`unknown command ${command}`);
}
process.stdout.write(JSON.stringify(await run(input)));
