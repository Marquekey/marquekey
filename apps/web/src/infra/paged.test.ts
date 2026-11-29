import assert from "node:assert/strict";
import { test } from "node:test";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { itemsOf, type Page, pagedQuery, pagePath } from "./paged.ts";

test("the cursor of the next page goes in the query string, next to the filters of the list", () => {
  assert.equal(pagePath("/v1/users", null), "/v1/users");
  assert.equal(pagePath("/v1/users", "eyJrIjoxfQ"), "/v1/users?cursor=eyJrIjoxfQ");
  assert.equal(pagePath("/v1/notifications?unread=true", "abc"), "/v1/notifications?unread=true&cursor=abc");
});

test("a list follows nextCursor until the last page and shows every item once", async () => {
  const pages: Record<string, Page<string>> = {
    "/v1/users": { data: ["a", "b"], nextCursor: "c1" },
    "/v1/users?cursor=c1": { data: ["c", "d"], nextCursor: "c2" },
    "/v1/users?cursor=c2": { data: ["e"], nextCursor: null },
  };
  const asked: string[] = [];
  const fetchPage = async <T>(_method: "GET", path: string): Promise<T> => {
    asked.push(path);
    return pages[path] as T;
  };
  const client = new QueryClient();
  const observer = new InfiniteQueryObserver(client, pagedQuery<string>(["users"], "/v1/users", fetchPage));
  await observer.refetch();
  while (observer.getCurrentResult().hasNextPage) {
    await observer.fetchNextPage();
  }
  assert.deepEqual(itemsOf(observer.getCurrentResult().data), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(asked, ["/v1/users", "/v1/users?cursor=c1", "/v1/users?cursor=c2"]);
});

test("fetchAllPages walks every cursor into one page with no next cursor", async () => {
  const { fetchAllPages } = await import("./paged.ts");
  const pages: Record<string, Page<string>> = {
    "/v1/issuers": { data: ["a"], nextCursor: "c1" },
    "/v1/issuers?cursor=c1": { data: ["b"], nextCursor: null },
  };
  const fetchPage = async <T>(_method: "GET", path: string): Promise<T> => pages[path] as T;
  assert.deepEqual(await fetchAllPages<string>("/v1/issuers", fetchPage), { data: ["a", "b"], nextCursor: null });
});
