import { type InfiniteData, infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "./api.ts";

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

type Fetch = <T>(method: "GET", path: string) => Promise<T>;

export function pagePath(path: string, cursor: string | null): string {
  if (!cursor) {
    return path;
  }
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}cursor=${encodeURIComponent(cursor)}`;
}

const ALL_PAGES_CEILING = 20;

export async function fetchAllPages<T>(path: string, fetchPage: Fetch = api): Promise<Page<T>> {
  const data: T[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < ALL_PAGES_CEILING; pages += 1) {
    const page: Page<T> = await fetchPage<Page<T>>("GET", pagePath(path, cursor));
    data.push(...page.data);
    cursor = page.nextCursor;
    if (cursor === null) {
      break;
    }
  }
  return { data, nextCursor: null };
}

export function itemsOf<T>(data: InfiniteData<Page<T>> | undefined): T[] {
  return data?.pages.flatMap((page) => page.data) ?? [];
}

export function pagedQuery<T>(queryKey: readonly unknown[], path: string, fetchPage: Fetch = api) {
  return infiniteQueryOptions({
    queryKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchPage<Page<T>>("GET", pagePath(path, pageParam)),
    getNextPageParam: (page: Page<T>) => page.nextCursor ?? undefined,
  });
}

export function useAllItems<T>(options: ReturnType<typeof pagedQuery<T>>) {
  const query = useInfiniteQuery(options);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  return {
    items: itemsOf(query.data),
    complete: query.isSuccess && !hasNextPage,
    isError,
    error: query.error,
  };
}
