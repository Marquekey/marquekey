import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import { withQuery } from "../infra/product-scope.ts";

export type ArtifactStatus = "draft" | "published" | "yanked";
export type LicenseState = "valid" | "grace" | "expired";

export interface ArtifactAccess {
  states: LicenseState[];
  plans: string[];
  features: string[];
  public: boolean;
  includeTrials: boolean;
  publishedBefore?: "contract_end";
}

export interface ArtifactFile {
  id: string;
  artifactId: string;
  platform: string;
  resellerId: string | null;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  storage: "local" | "s3";
  uploadedAt: string | null;
  createdAt: string;
}

export interface Artifact {
  id: string;
  productId: string;
  mode: string;
  name: string;
  slug: string;
  channel: string;
  version: string;
  notesMd: string;
  access: ArtifactAccess;
  status: ArtifactStatus;
  publishedAt: string | null;
  yankedAt: string | null;
  yankReason: string | null;
  files: ArtifactFile[];
  createdAt: string;
  updatedAt: string;
}

export interface UploadTarget {
  method: "PUT";
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
  needsCredential: boolean;
}

export interface ArtifactStorage {
  kind: "local" | "s3";
  config: { endpoint?: string; region: string; bucket: string; folder?: string } | null;
  hasCredentials: boolean;
  isDefault: boolean;
  verifiedAt: string | null;
  maxFileBytes: number;
}

export const ARTIFACTS_KEY = ["artifacts"] as const;

export const artifactsQuery = (mode: string, productId: string | null) =>
  pagedQuery<Artifact>([...ARTIFACTS_KEY, "list", mode, productId], withQuery("/v1/artifacts", { productId }));

export const artifactStorageQuery = () =>
  queryOptions({
    queryKey: [...ARTIFACTS_KEY, "storage"],
    queryFn: () => api<ArtifactStorage>("GET", "/v1/artifact-storage"),
    retry: false,
  });

export const DEFAULT_ACCESS: ArtifactAccess = {
  states: ["valid", "grace"],
  plans: [],
  features: [],
  public: false,
  includeTrials: false,
};

export async function sha256Of(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
