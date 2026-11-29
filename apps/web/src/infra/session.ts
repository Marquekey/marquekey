import type { AccessLevel } from "@marquekey/platform/roles";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { api } from "./api.ts";

export type Role = "owner" | "admin" | "developer" | "sales" | "support" | "viewer" | "none";

export interface Me {
  user: {
    id: string;
    email: string;
    name: string;
    locale: string | null;
    isInstanceOperator: boolean;
    emailLogin: boolean;
    twoFactorEnabled: boolean;
    hasPasskey: boolean;
    socialAccounts: { id: string; provider: "github" | "google"; linkedAt: string }[];
  };
  session: {
    id: string;
    kind: string;
    authMethod: string;
    ssoConnectionId: string | null;
    secondFactorAt: string | null;
    isSecondFactorDeferred: boolean;
    vendorId: string | null;
  };
  vendors: {
    membershipId: string;
    id: string;
    name: string;
    slug: string;
    role: Role;
    resellerId: string | null;
    grants: ProductGrant[];
  }[];
}

export interface ProductGrant {
  productId: string;
  levels: Record<string, AccessLevel>;
}

export interface AuthOptions {
  passkeysEnabled: boolean;
  socialProviders: ("github" | "google")[];
  credentialRules: { minLength: number };
  turnstileSiteKey: string | null;
  isCloud: boolean;
}

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () => api<Me>("GET", "/v1/me"),
  retry: false,
});

export const authOptionsQuery = queryOptions({
  queryKey: ["auth-options"],
  queryFn: () => api<AuthOptions>("GET", "/v1/auth-options"),
  staleTime: 60_000,
});

export const setupStatusQuery = queryOptions({
  queryKey: ["setup"],
  queryFn: () => api<{ isRequired: boolean }>("GET", "/v1/setup"),
  staleTime: 60_000,
});

export const MeContext = createContext<Me | null>(null);

export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) {
    throw new Error("the layout loads the signed-in user before its pages render");
  }
  return me;
}

export type MeVendor = Me["vendors"][number];

export function currentVendorOf(me: Me): MeVendor | null {
  return me.vendors.find((vendor) => vendor.id === me.session.vendorId) ?? null;
}

export function useCurrentVendor(): MeVendor | null {
  return currentVendorOf(useMe());
}

export function useVendorRole(): Role {
  return useCurrentVendor()?.role ?? "none";
}

export function useIsCloud(): boolean {
  return useQuery(authOptionsQuery).data?.isCloud === true;
}
