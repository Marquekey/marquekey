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

const selected = await import("#mldsa");
const { isAvailable } = await import("../../src/mldsa.webcrypto.ts");
if (!("nobleMldsa" in selected) || (await isAvailable())) {
  process.stderr.write("noble-adapter: ML-DSA does not go through the noble adapter of the browser variant\n");
  process.exit(1);
}

await import("../../bin/format-verify-cli.ts");
