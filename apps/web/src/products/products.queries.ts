import type { Mode } from "@marquekey/ui/mode-switch.tsx";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { HostCertificate } from "../infra/certificate-state.tsx";
import { fetchAllPages, type Page, pagedQuery } from "../infra/paged.ts";

export type { Mode };
export type SaleMode = "sales_led" | "self_service" | "hybrid";

interface ProductMode {
  mode: Mode;
  trustMode: "simple" | "chain";
  hasRoot: boolean;
  wentLiveAt: string | null;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  defaultLocale: string;
  srcUrl: string | null;
  hostnameReporting: boolean;
  labelsReporting: boolean;
  customerNameInDocument: boolean;
  saleMode: SaleMode;
  modes: ProductMode[];
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type Labels = Partial<Record<"en" | "es" | "pt-BR", string>>;

export interface Feature {
  id: string;
  code: string;
  labels: Labels;
  sellable: boolean;
  archivedAt: string | null;
}

export interface Limit {
  id: string;
  code: string;
  featureCode: string | null;
  unit: string | null;
  labels: Labels;
  archivedAt: string | null;
}

export interface MetadataSchema {
  version: number;
  schema: unknown;
  createdAt: string;
}

export interface ProductHost {
  id: string;
  host: string;
  mode: Mode | null;
  status: "pending" | "verified" | "alias";
  verificationRecord: { type: "TXT"; name: string; value: string } | null;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  certificate: HostCertificate | null;
}

export interface Trust {
  productId: string;
  mode: Mode;
  trustMode: "simple" | "chain";
  root: {
    id: string;
    publicKey: string;
    status: "active" | "retired" | "compromised";
    custody: "server" | "root_app" | "kms";
    backupDownloadedAt: string | null;
    createdAt: string;
  } | null;
  activeKid: string | null;
  revocationSeq: number | null;
}

interface IssuerCertificate {
  id: string;
  rootId: string;
  nbf: string;
  exp: string;
  certificate: string;
}

export interface IssuerKey {
  kid: string;
  productId: string;
  publicKey: string;
  status: "pending" | "active" | "retired";
  createdAt: string;
  revokedAt: string | null;
  current: IssuerCertificate | null;
  next: IssuerCertificate | null;
}

export interface CatalogFile {
  v: number;
  product?: string;
  features: { code: string; labels?: Labels; sellable?: boolean; archived?: boolean }[];
  limits: { code: string; featureCode?: string | null; unit?: string | null; labels?: Labels; archived?: boolean }[];
  metadataSchema?: unknown;
}

export const PRODUCTS_KEY = ["products"] as const;

export interface GoLiveItem {
  id: string;
  label: string;
  required: boolean;
  done: boolean;
}

export interface GoLiveChecklist {
  productId: string;
  items: GoLiveItem[];
  ready: boolean;
}

export const GO_LIVE_ACTIONS: Record<string, string> = {
  live_root: "/trust",
  root_backup: "/trust",
  live_plan: "/plans/new",
  brand_logo: "/brand",
  brand_domain: "/brand/domains",
  store_price: "/plans",
  sale_channel: "/sales",
  snippet_live: "/developers/add-to-your-app",
};

export const goLiveChecklistQuery = (productId: string) =>
  queryOptions({
    queryKey: [...PRODUCTS_KEY, "go-live", productId],
    queryFn: () => api<GoLiveChecklist>("GET", `/v1/products/${productId}/modes/live/go-live`),
  });

export const productListQuery = (archived: boolean) =>
  pagedQuery<Product>([...PRODUCTS_KEY, "list", archived], archived ? "/v1/products?archived=include" : "/v1/products");

export const productQuery = (id: string) =>
  queryOptions({ queryKey: [...PRODUCTS_KEY, "one", id], queryFn: () => api<Product>("GET", `/v1/products/${id}`) });

export const featuresQuery = (productId: string) =>
  pagedQuery<Feature>([...PRODUCTS_KEY, "features", productId], `/v1/products/${productId}/features?archived=include`);

export const limitsQuery = (productId: string) =>
  pagedQuery<Limit>([...PRODUCTS_KEY, "limits", productId], `/v1/products/${productId}/limits?archived=include`);

export const schemasQuery = (productId: string) =>
  queryOptions({
    queryKey: [...PRODUCTS_KEY, "schemas", productId],
    queryFn: () => api<Page<MetadataSchema>>("GET", `/v1/products/${productId}/metadata-schemas?limit=1`),
  });

export const hostsQuery = (productId: string) =>
  queryOptions({
    queryKey: [...PRODUCTS_KEY, "hosts", productId],
    queryFn: () => fetchAllPages<ProductHost>(`/v1/products/${productId}/hosts`),
  });

export const trustQuery = (productId: string, mode: Mode) =>
  queryOptions({
    queryKey: [...PRODUCTS_KEY, "trust", productId, mode],
    queryFn: () => api<Trust>("GET", `/v1/products/${productId}/modes/${mode}/root`),
  });

export interface PublicRoot {
  publicKey: string;
  kid: string;
  status: NonNullable<Trust["root"]>["status"];
}

export interface ProductPublicKeys {
  productId: string;
  test: PublicRoot | null;
  live: PublicRoot | null;
}

export const publicKeysQuery = (productId: string) =>
  queryOptions({
    queryKey: [...PRODUCTS_KEY, "public-keys", productId],
    queryFn: () => api<ProductPublicKeys>("GET", `/v1/products/${productId}/public-keys`),
  });

export const issuersQuery = (productId: string, mode: Mode) =>
  queryOptions({
    queryKey: [...PRODUCTS_KEY, "issuers", productId, mode],
    queryFn: () => fetchAllPages<IssuerKey>(`/v1/products/${productId}/modes/${mode}/issuers`),
  });
