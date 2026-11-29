import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, hasStatus } from "./api.ts";
import type {
  ChangeOptions,
  OwnTrial,
  Page,
  PortalAccount,
  PortalActivation,
  PortalInvoice,
  PortalLicense,
  PortalLicenseDetail,
  PortalRelease,
  PortalReseller,
  PortalUsage,
  PublicBrand,
  PublicLinks,
} from "./types.ts";

export const meQuery = queryOptions({
  queryKey: ["me"],
  queryFn: () =>
    api<PortalAccount>("GET", "/v1/store/me").catch((error: unknown) => {
      if (hasStatus(error, 401)) {
        return null;
      }
      throw error;
    }),
  staleTime: 60_000,
  retry: false,
});

export const brandQuery = (product: string | null) =>
  queryOptions({
    queryKey: ["brand", product],
    queryFn: () =>
      api<PublicBrand>(
        "GET",
        product === null ? "/v1/public/brand" : `/v1/public/brand?product=${encodeURIComponent(product)}`,
      ),
    staleTime: 5 * 60_000,
    retry: false,
  });

export const linksQuery = (slug: string) =>
  queryOptions({
    queryKey: ["links", slug],
    queryFn: () => api<PublicLinks>("GET", `/v1/public/links?product=${encodeURIComponent(slug)}`),
    staleTime: 60_000,
    retry: false,
  });

function paged<T>(key: readonly unknown[], path: string, limit: number, extra = "") {
  return infiniteQueryOptions({
    queryKey: key,
    queryFn: ({ pageParam }) =>
      api<Page<T>>(
        "GET",
        `${path}?limit=${limit}${extra}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: "",
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
}

export const portalResellersQuery = queryOptions({
  queryKey: ["resellers"],
  queryFn: () => api<{ data: PortalReseller[] }>("GET", "/v1/portal/resellers"),
  retry: false,
});

export const licensesQuery = (slug: string | null) =>
  paged<PortalLicense>(
    ["licenses", slug],
    "/v1/portal/licenses",
    50,
    slug === null ? "" : `&product=${encodeURIComponent(slug)}`,
  );

export const activationsQuery = (licenseId: string) =>
  paged<PortalActivation>(
    ["activations", licenseId],
    `/v1/portal/licenses/${encodeURIComponent(licenseId)}/activations`,
    20,
  );

export const licenseQuery = (licenseId: string) =>
  queryOptions({
    queryKey: ["license", licenseId],
    queryFn: () => api<PortalLicenseDetail>("GET", `/v1/portal/licenses/${encodeURIComponent(licenseId)}`),
    retry: false,
  });

export const usageQuery = (licenseId: string) =>
  queryOptions({
    queryKey: ["usage", licenseId],
    queryFn: () => api<PortalUsage>("GET", `/v1/portal/licenses/${encodeURIComponent(licenseId)}/usage`),
    retry: false,
  });

export const downloadsQuery = (licenseId: string) =>
  queryOptions({
    queryKey: ["downloads", licenseId],
    queryFn: () =>
      api<{ data: PortalRelease[] }>("GET", `/v1/portal/licenses/${encodeURIComponent(licenseId)}/downloads`),
    retry: false,
  });

export const invoicesQuery = queryOptions({
  queryKey: ["invoices"],
  queryFn: () => api<{ data: PortalInvoice[] }>("GET", "/v1/portal/invoices"),
  retry: false,
});

export const changeOptionsQuery = (licenseId: string) =>
  queryOptions({
    queryKey: ["change-options", licenseId],
    queryFn: () => api<ChangeOptions>("GET", `/v1/portal/licenses/${encodeURIComponent(licenseId)}/change-options`),
    staleTime: 60_000,
    retry: false,
  });

export const ownTrialsQuery = queryOptions({
  queryKey: ["own-trials"],
  queryFn: () => api<{ data: OwnTrial[] }>("GET", "/v1/store/trials"),
  retry: false,
});

export function prefetchUsagePage(client: QueryClient, licenseId: string) {
  return Promise.all([client.prefetchQuery(licenseQuery(licenseId)), client.prefetchQuery(usageQuery(licenseId))]);
}

export function prefetchLicensePage(client: QueryClient, licenseId: string) {
  return Promise.all([
    client.prefetchQuery(licenseQuery(licenseId)),
    client.prefetchQuery(usageQuery(licenseId)),
    client.prefetchInfiniteQuery(activationsQuery(licenseId)),
    client.prefetchQuery(changeOptionsQuery(licenseId)),
  ]);
}

export function prefetchChangePage(client: QueryClient, licenseId: string) {
  return Promise.all([
    client.prefetchQuery(licenseQuery(licenseId)),
    client.prefetchQuery(changeOptionsQuery(licenseId)),
  ]);
}
