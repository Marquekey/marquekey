import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { Page } from "../infra/paged.ts";

export const BRAND_SCHEMES = ["light", "dark"] as const;
export type BrandScheme = (typeof BRAND_SCHEMES)[number];

export const BRAND_COLOR_KEYS = ["primary", "accent", "background", "foreground"] as const;
export type BrandColorKey = (typeof BRAND_COLOR_KEYS)[number];

export type BrandColors = Record<BrandScheme, Record<BrandColorKey, string>>;

const BRAND_FONTS = ["inter", "system", "serif", "mono", "custom"] as const;
export type BrandFont = (typeof BRAND_FONTS)[number];

const ASSET_KINDS = ["logo_light", "logo_dark", "favicon", "font_woff2"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export type Palette = Record<string, string>;

export interface Brand {
  id: string;
  name: string;
  colors: BrandColors;
  font: BrandFont | null;
  radius: number;
  supportEmail: string | null;
  supportUrl: string | null;
  termsUrl: string | null;
  privacyUrl: string | null;
  legalName: string | null;
  palettes: Record<BrandScheme, Palette>;
  assets: Record<AssetKind, { contentType: string; sha256: string; size: number } | null>;
  updatedAt: string;
}

interface ContrastFailure {
  scheme: BrandScheme;
  foreground: "foreground" | "primary";
  background: string;
  ratio: number;
  minimum: number;
  suggestion: string;
}

export interface BrandPreview {
  palettes: Record<BrandScheme, Palette>;
  failures: ContrastFailure[];
}

export const DEFAULT_COLORS: BrandColors = {
  light: { primary: "#1d4ed8", accent: "#e0e7ff", background: "#ffffff", foreground: "#111827" },
  dark: { primary: "#93c5fd", accent: "#1e293b", background: "#0b1120", foreground: "#f9fafb" },
};

export const BRAND_KEY = ["brand"] as const;

export const brandQuery = queryOptions({
  queryKey: [...BRAND_KEY, "current"],
  queryFn: async () => (await api<Page<Brand>>("GET", "/v1/brands?limit=1")).data[0] ?? null,
});

export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function previewQuery(colors: BrandColors) {
  return queryOptions({
    queryKey: [...BRAND_KEY, "preview", JSON.stringify(colors)],
    queryFn: () => api<BrandPreview>("POST", "/v1/brands/preview", { colors }),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function assetUrl(brand: Brand, kind: AssetKind): string | null {
  const asset = brand.assets[kind];
  return asset ? `/v1/brands/${brand.id}/assets/${kind}?v=${asset.sha256.slice(0, 12)}` : null;
}
