import { queryOptions } from "@tanstack/react-query";
import { api } from "../../infra/api.ts";

type RootStatus = "active" | "retired" | "compromised";

export interface ProductRoot {
  id: string;
  publicKey: string;
  status: RootStatus;
  custody: "server" | "root_app" | "kms";
  minVersion: string | null;
  isCurrent: boolean;
  promotedAt: string | null;
  certificatesUntil: string | null;
  createdAt: string;
}

export interface ProductRoots {
  trustMode: "simple" | "chain";
  isImported: boolean;
  data: ProductRoot[];
  publicKeys: string[];
  issuers: { kind: "vendor" | "reseller" | "distribution"; kid: string }[];
  brandsToResign: number;
}

export interface RootAdoption {
  targetPercent: number;
  windowDays: number;
  roots: {
    rootId: string;
    minVersion: string | null;
    total: number;
    adopted: number;
    left: number;
    withoutVersion: number;
    percent: number;
    isReached: boolean;
  }[];
}

export const ROTATION_KEY = ["root-rotation"] as const;

export const rootsQuery = (productId: string, mode: string) =>
  queryOptions({
    queryKey: [...ROTATION_KEY, "roots", productId, mode],
    queryFn: () => api<ProductRoots>("GET", `/v1/products/${productId}/roots`),
  });

export const adoptionQuery = (productId: string, mode: string) =>
  queryOptions({
    queryKey: [...ROTATION_KEY, "adoption", productId, mode],
    queryFn: () => api<RootAdoption>("GET", `/v1/products/${productId}/roots/adoption`),
  });
