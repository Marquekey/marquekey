import { ApiError } from "@marquekey/ui/api-error.ts";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../infra/api.ts";
import { downloadFrom } from "../../infra/download.ts";
import { pagedQuery } from "../../infra/paged.ts";
import type { WithReauth } from "../../infra/reauth.tsx";

const ASSET_SLOTS = ["logo_light", "logo_dark", "favicon", "font"] as const;
export type AssetSlot = (typeof ASSET_SLOTS)[number];

export interface DistributionIssuer {
  kid: string;
  productId: string;
  mode: string;
  publicKey: string;
  custody: "server" | "root_app" | "kms";
  status: "pending" | "active" | "retired" | "revoked";
  exp: string | null;
  createdAt: string;
}

interface AssetSlotDefinition {
  required: boolean;
  types: string[];
  maxBytes: number | null;
  maxWidth: number | null;
  maxHeight: number | null;
}

export interface BrandSchema {
  productId: string;
  version: number;
  schema: Record<string, unknown>;
  assetSlots: Partial<Record<AssetSlot, AssetSlotDefinition>>;
  createdAt: string;
}

export interface BrandVersion {
  brandId: string;
  version: number;
  schemaVersion: number;
  brand: Record<string, unknown>;
  assets: Record<string, string>;
  isSigned: boolean;
  signedAt: string | null;
  exp: string | null;
  createdAt: string;
}

export interface DistributionBrand {
  id: string;
  productId: string;
  mode: string;
  resellerId: string | null;
  name: string;
  currentVersion: number;
  createdAt: string;
  current: BrandVersion;
}

export const DISTRIBUTION_KEY = ["distribution"] as const;

export const issuersQuery = (productId: string, mode: string) =>
  queryOptions({
    queryKey: [...DISTRIBUTION_KEY, "issuers", productId, mode],
    queryFn: () => api<{ data: DistributionIssuer[] }>("GET", `/v1/distribution/issuers?productId=${productId}`),
  });

export const schemasQuery = (productId: string, mode: string) =>
  queryOptions({
    queryKey: [...DISTRIBUTION_KEY, "schemas", productId, mode],
    queryFn: () =>
      api<{ data: BrandSchema[]; nextBefore: number | null }>(
        "GET",
        `/v1/distribution/schemas?productId=${productId}&limit=1`,
      ),
  });

export const brandsQuery = (productId: string, mode: string) =>
  pagedQuery<DistributionBrand>(
    [...DISTRIBUTION_KEY, "brands", productId, mode],
    `/v1/distribution/brands?productId=${productId}`,
  );

export const versionsQuery = (brandId: string) =>
  queryOptions({
    queryKey: [...DISTRIBUTION_KEY, "versions", brandId],
    queryFn: () =>
      api<{ data: BrandVersion[]; nextBefore: number | null }>("GET", `/v1/distribution/brands/${brandId}/versions`),
  });

export function installDistributionIssuer(
  withReauth: WithReauth,
  productId: string,
  certificate: string,
): Promise<unknown> {
  return withReauth(() => api("POST", "/v1/distribution/issuers", { productId, certificate: certificate.trim() }));
}

export function downloadBundle(brandId: string, version: number): Promise<void> {
  return downloadFrom(`/v1/distribution/brands/${brandId}/bundle?version=${version}`, `${brandId}-v${version}.zip`);
}

export async function fileAsBase64(file: File): Promise<string> {
  let text = "";
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return btoa(text);
}

export function rootSignatureRequest(error: unknown): unknown {
  return error instanceof ApiError && error.code === "distribution_root_signature_required"
    ? error.problem.request
    : null;
}
