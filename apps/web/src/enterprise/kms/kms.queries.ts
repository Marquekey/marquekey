import { queryOptions } from "@tanstack/react-query";
import { api } from "../../infra/api.ts";
import type { WithReauth } from "../../infra/reauth.tsx";

export const KMS_PROVIDERS = ["gcp_kms", "pkcs11"] as const;
export type KmsProvider = (typeof KMS_PROVIDERS)[number] | "aws_kms";
export type KmsPurpose = "issuer" | "distribution" | "root";
export type KmsStatus = "active" | "failing" | "retired";

export interface KmsKey {
  id: string;
  provider: KmsProvider;
  mldsaKeyRef: string;
  ed25519KeyRef: string;
  publicKey: string;
  purpose: KmsPurpose;
  status: KmsStatus;
  createdAt: string;
}

export const KMS_KEYS_KEY = ["kms-keys"] as const;

export const kmsKeysQuery = queryOptions({
  queryKey: KMS_KEYS_KEY,
  queryFn: async () => (await api<{ data: KmsKey[] }>("GET", "/v1/kms-keys")).data,
});

export function retireKmsKey(withReauth: WithReauth, id: string): Promise<unknown> {
  return withReauth(() => api("DELETE", `/v1/kms-keys/${id}`));
}

export type KmsCredentials = Record<string, string>;

export function credentialsOf(values: KmsCredentials): KmsCredentials {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ""));
}
