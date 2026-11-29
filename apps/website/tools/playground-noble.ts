import { runPlaygroundVector } from "../src/format/format.playground.ts";
import { playgroundChoices } from "../src/format/format.vectors.ts";

const subtle = globalThis.crypto.subtle;
const importKey = subtle.importKey.bind(subtle) as (...args: unknown[]) => Promise<CryptoKey>;

function algorithmName(algorithm: unknown): string {
  return typeof algorithm === "string" ? algorithm : String((algorithm as { name?: unknown }).name);
}

Object.defineProperty(subtle, "importKey", {
  value: (format: unknown, keyData: unknown, algorithm: unknown, extractable: unknown, usages: unknown) =>
    algorithmName(algorithm).toUpperCase().startsWith("ML-DSA")
      ? Promise.reject(new DOMException("Unrecognized algorithm name", "NotSupportedError"))
      : importKey(format, keyData, algorithm, extractable, usages),
});

const outcomes = [];
for (const choice of playgroundChoices) {
  const outcome = await runPlaygroundVector(choice.vector);
  outcomes.push({ id: choice.vector.id, result: outcome.result, reason: outcome.reason, code: outcome.code });
}
process.stdout.write(`${JSON.stringify(outcomes)}\n`);
