import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, hasStatus } from "./api.ts";
import type { PublicBrand, PublicLinks, StoreAccount, StoreCatalog } from "./types.ts";

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () =>
    api<StoreAccount>("GET", "/v1/store/me").catch((error: unknown) => {
      if (hasStatus(error, 401)) {
        return null;
      }
      throw error;
    }),
  staleTime: 60_000,
  retry: false,
});

export const brandQuery = queryOptions({
  queryKey: ["brand"],
  queryFn: () => api<PublicBrand>("GET", "/v1/public/brand"),
  staleTime: 5 * 60_000,
  retry: false,
});

export const productsQuery = queryOptions({
  queryKey: ["products"],
  queryFn: () => api<{ data: { slug: string; name: string }[] }>("GET", "/v1/store/products"),
  staleTime: 60_000,
  retry: false,
});

export const catalogQuery = (slug: string) =>
  queryOptions({
    queryKey: ["catalog", slug],
    queryFn: () => api<StoreCatalog>("GET", `/v1/store/${encodeURIComponent(slug)}/catalog`),
    staleTime: 60_000,
    retry: false,
  });

export const linksQuery = (slug: string) =>
  queryOptions({
    queryKey: ["links", slug],
    queryFn: () => api<PublicLinks>("GET", `/v1/public/links?product=${encodeURIComponent(slug)}`),
    staleTime: 60_000,
    retry: false,
  });

export const licensesQuery = <T>() =>
  infiniteQueryOptions({
    queryKey: ["licenses"],
    queryFn: ({ pageParam }) =>
      api<{ data: T[]; nextCursor: string | null }>(
        "GET",
        `/v1/portal/licenses?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });

export const orderLicenseQuery = (licenseId: string) =>
  queryOptions({
    queryKey: ["order-license", licenseId],
    queryFn: () =>
      api<{ canCreateActivationLink: boolean }>("GET", `/v1/portal/licenses/${encodeURIComponent(licenseId)}`),
    retry: false,
  });
