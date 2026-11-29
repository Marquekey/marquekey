import { sendJson as api } from "@marquekey/ui/api-error.ts";
import { queryOptions } from "@tanstack/react-query";

export interface RootKey {
  kid: string;
  vendorId: string;
  productId: string;
  mode: "test" | "live";
  publicKey: string;
  subs: string[];
  revoked: string[];
  revocationSeq: number | null;
  createdAt: string;
}

export interface Signature {
  id: string;
  rootKid: string;
  typ: "issuer+jwt" | "revocation+jwt" | "brand+jwt";
  subject: string;
  tokenSha256: string;
  signedAt: string;
}

export interface ClientSummary {
  id: string;
  slug: string;
  name: string;
  brandVersion: number;
  archivedAt: string | null;
  createdAt: string;
}

export interface ClientDetail extends ClientSummary {
  updatedAt: string;
  brand: Record<string, unknown>;
  assets: Record<string, { sha256: string; contentType: string }>;
  versions: { version: number; assets: Record<string, string>; createdAt: string }[];
  certificates: { id: string; issuerKid: string; exp: string; createdAt: string }[];
}

export interface Certificate {
  id: string;
  rootKid: string;
  productId: string;
  mode: "test" | "live";
  clientId: string | null;
  sub: string;
  name: string | null;
  cap: string[];
  exp: string;
  createdAt: string;
}

export const SLUG_PATTERN = "[a-z0-9][a-z0-9\\-]{0,39}";

export const clientsPath: string = "/clients";
export const clientPath = (id: string): string => `/clients/${id}`;

export const certificateFileUrl = (id: string) => `/v1/certificates/${id}/file`;

export const setupQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: () => api<{ isComplete: boolean }>("GET", "/v1/setup"),
});

export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: () => api<{ email: string }>("GET", "/v1/sessions/current"),
  retry: false,
});

export const rootKeysQuery = queryOptions({
  queryKey: ["root-keys"],
  queryFn: () => api<RootKey[]>("GET", "/v1/root-keys"),
});

export const SIGNATURES_SHOWN = 50;

export const signaturesQuery = queryOptions({
  queryKey: ["signatures", SIGNATURES_SHOWN],
  queryFn: () => api<Signature[]>("GET", `/v1/signatures?limit=${SIGNATURES_SHOWN}`),
});

export const clientsQuery = queryOptions({
  queryKey: ["clients"],
  queryFn: () => api<ClientSummary[]>("GET", "/v1/clients"),
});

export const clientQuery = (id: string) =>
  queryOptions({
    queryKey: ["clients", id],
    queryFn: () => api<ClientDetail>("GET", `/v1/clients/${id}`),
  });

export const CERTIFICATES_SHOWN = 100;

export const certificatesQuery = queryOptions({
  queryKey: ["certificates"],
  queryFn: () => api<Certificate[]>("GET", `/v1/certificates?limit=${CERTIFICATES_SHOWN}`),
});
