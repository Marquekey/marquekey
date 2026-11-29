import type { VerifiedCertificate } from "./certificate.ts";
import { fail, readDates, readId, readInteger, readObject } from "./claims.ts";
import { BRAND_TYP, type DocumentMode, isRelativePath, SHA256_HEX } from "./grammar.ts";
import { type JsonObject, type JsonValue, withPlainNumbers } from "./json.ts";
import { checkLeafDates, type LeafCommonClaims, type LeafContext, verifyLeafEnvelope } from "./leaf.ts";
import type { VerifierWarning } from "./verifier-errors.ts";

export interface BrandAsset {
  kind: string;
  path: string;
  sha256: string;
}

export interface BrandClaims {
  iss: string;
  aud: string;
  mod: DocumentMode;
  sub: string;
  ver: number;
  iat: number;
  nbf: number;
  exp: number;
  brand: JsonObject;
  assets: BrandAsset[];
}

function readAsset(value: JsonValue): BrandAsset {
  const entry = readObject(value);
  const { path, sha256 } = entry;
  if (typeof path !== "string" || !isRelativePath(path)) {
    fail();
  }
  if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
    fail();
  }
  return { kind: readId(entry.kind), path, sha256 };
}

function readBrandClaims(payload: JsonObject, common: LeafCommonClaims): BrandClaims {
  const sub = readId(payload.sub);
  const ver = readInteger(payload.ver);
  if (ver === 0 || !Array.isArray(payload.assets)) {
    fail();
  }
  const dates = readDates(payload);
  const assets = payload.assets.map(readAsset);
  if (new Set(assets.map((asset) => asset.path.toLowerCase())).size !== assets.length) {
    fail();
  }
  const brand = withPlainNumbers(readObject(payload.brand)) as JsonObject;
  return { ...common, sub, ver, ...dates, brand, assets };
}

export async function verifyBrand(
  token: string,
  certificate: VerifiedCertificate,
  context: LeafContext,
): Promise<{ claims: BrandClaims; warnings: VerifierWarning[] }> {
  const { payload, common } = await verifyLeafEnvelope(token, BRAND_TYP, certificate, context.config);
  const claims = readBrandClaims(payload, common);
  return { claims, warnings: checkLeafDates(claims, certificate.claims, context) };
}
