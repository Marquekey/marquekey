import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import type { licensesQuery } from "./queries.ts";

export function useAllPages(options: ReturnType<typeof licensesQuery>) {
  const query = useInfiniteQuery(options);
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  return {
    items: query.data?.pages.flatMap((page) => page.data) ?? [],
    complete: query.isSuccess && !hasNextPage,
    error: query.error,
    isError,
  };
}
