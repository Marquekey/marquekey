import { queryOptions } from "@tanstack/react-query";
import { api } from "../infra/api.ts";
import { pagedQuery } from "../infra/paged.ts";
import type { Role } from "../infra/session.ts";

export interface VendorUser {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: Role;
  twoFactorEnabled: boolean;
  hasPasskey: boolean;
  isInstanceOperator: boolean;
}

export interface Policy {
  sessionMaxAgeHours: number | null;
  sessionIdleMinutes: number | null;
  ssoRequired: boolean;
  instance: { sessionMaxAgeHours: number; sessionIdleMinutes: number };
}

export const USERS_KEY = ["users"] as const;
export const AUTH_POLICY_KEY = ["auth-policy"] as const;

export const usersQuery = pagedQuery<VendorUser>(USERS_KEY, "/v1/users");

export const authPolicyQuery = queryOptions({
  queryKey: AUTH_POLICY_KEY,
  queryFn: () => api<Policy>("GET", "/v1/auth-policy"),
});
