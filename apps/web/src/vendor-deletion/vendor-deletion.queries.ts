import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";

interface CustomerRenewals {
  connectionId: string;
  accountId: string;
  connectionStatus: string;
  renewing: number;
}

export interface VendorDeletion {
  slug: string;
  status: string;
  deletionRequestedAt: string | null;
  purgeAt: string | null;
  subscription: { status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null } | null;
  customerSubscriptions: CustomerRenewals[];
  activeInstances: number;
  movedInstances: number;
  rootsWithoutBackup: { productId: string; productName: string }[];
}

export const DELETION_KEY = ["vendor-deletion"] as const;

export const deletionQuery = queryOptions({
  queryKey: DELETION_KEY,
  queryFn: () => api<VendorDeletion>("GET", "/v1/cloud/vendor/delete"),
  retry: false,
});
