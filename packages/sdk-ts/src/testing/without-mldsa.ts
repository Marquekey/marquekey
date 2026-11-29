const subtle = globalThis.crypto.subtle;
const importKey = subtle.importKey.bind(subtle) as (...args: unknown[]) => Promise<CryptoKey>;

function algorithmName(algorithm: unknown): unknown {
  return typeof algorithm === "object" && algorithm !== null ? (algorithm as { name?: unknown }).name : algorithm;
}

Object.defineProperty(subtle, "importKey", {
  configurable: true,
  value: (...args: unknown[]) =>
    algorithmName(args[2]) === "ML-DSA-65"
      ? Promise.reject(new DOMException("Unrecognized algorithm name", "NotSupportedError"))
      : importKey(...args),
});
