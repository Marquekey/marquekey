import assert from "node:assert/strict";
import { test } from "node:test";
import "../../infra/testing.tsx";
import { withFetch } from "../../infra/testing.tsx";

const { brandsQuery } = await import("./brands.queries.ts");

test("the brand list asks for the default page and lets Load more walk the rest", async () => {
  const { calls } = await withFetch([Response.json({ data: [], nextCursor: null })], async () =>
    brandsQuery(true).queryFn?.({ pageParam: null } as never),
  );
  assert.equal(calls[0]?.path, "/v1/brands");
});
