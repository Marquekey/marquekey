import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import type { Role } from "../infra/session.ts";

export interface CloudVendor {
  id: string;
  membershipId: string;
  name: string;
  role: Role;
  plan: string | null;
  status: string;
  blocksNewVendor: boolean;
  isCurrent: boolean;
}

export const cloudVendorsQuery = queryOptions({
  queryKey: ["cloud-vendors"],
  queryFn: () => api<{ data: CloudVendor[] }>("GET", "/v1/cloud/vendors"),
  retry: false,
  staleTime: 60_000,
});
