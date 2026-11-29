import { type BrandClaims, type StoredRevocations, verifyBrandBundle } from "@marquekey/format/verify";
import { type Config, configOf } from "./config.ts";
import { loadContracts } from "./contracts.ts";
import { expiredCode, invalidConfig, MarquekeyError, sdkError, toDocumentError } from "./errors.ts";
import { warnDeveloper } from "./license.ts";
import { decodeState } from "./state.ts";
import { defaultStorage } from "./storage.ts";
import type { VerifyBrandOptions } from "./types.ts";

function isAssetMap(value: unknown): value is Record<string, Uint8Array> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((bytes) => bytes instanceof Uint8Array)
  );
}

async function storedRevocations(config: Config): Promise<StoredRevocations> {
  const storage = config.storage ?? defaultStorage(config.product);
  const stored = await storage.read().catch((error: unknown) => {
    throw error instanceof MarquekeyError ? error : invalidConfig("storage", error);
  });
  return stored === null ? {} : decodeState(stored.data, config.product).revocations;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function assertSignedAssets(claims: BrandClaims, assets: Record<string, Uint8Array>): Promise<void> {
  const signed = new Map(claims.assets.map((asset) => [asset.path, asset.sha256]));
  const paths = Object.keys(assets);
  if (paths.length !== signed.size || !paths.every((path) => signed.has(path))) {
    throw sdkError("artifact_integrity_failed");
  }
  for (const [path, bytes] of Object.entries(assets)) {
    if ((await sha256Hex(new Uint8Array(bytes))) !== signed.get(path)) {
      throw sdkError("artifact_integrity_failed");
    }
  }
}

export async function verifyBrand(bundle: string, options: VerifyBrandOptions): Promise<BrandClaims> {
  await loadContracts();
  const { assets, ...loadOptions } = options;
  if (!isAssetMap(assets)) {
    throw invalidConfig("assets");
  }
  const config = await configOf(loadOptions, false);
  const revocations = await storedRevocations(config);
  const result = await verifyBrandBundle(bundle, {
    product: config.product,
    roots: config.roots,
    revokedIssuers: config.revokedIssuers,
    now: Math.floor(config.clock() / 1000),
    revocations,
  }).catch((error: unknown) => {
    throw toDocumentError(error);
  });
  const onWarning = config.onWarning ?? warnDeveloper;
  for (const code of result.warnings) {
    onWarning({ code });
  }
  if (result.state.result === "expired") {
    throw sdkError(expiredCode(result.state.reason), { date: new Date(result.brand.exp * 1000).toISOString() });
  }
  await assertSignedAssets(result.brand, assets);
  return result.brand;
}
