import assert from "node:assert/strict";
import { test } from "node:test";
import { withFetch } from "../infra/testing.tsx";

const { countPendingGrants } = await import("./support-access.queries.ts");

const grant = (id: string, state: string) => ({ id, state });

test("the pending support requests are counted across every page", async () => {
  const { result, calls } = await withFetch(
    [
      Response.json({ data: [grant("sag_1", "active"), grant("sag_2", "pending")], nextCursor: "abc" }),
      Response.json({ data: [grant("sag_3", "pending")], nextCursor: null }),
    ],
    countPendingGrants,
  );
  assert.equal(result, 2);
  assert.equal(calls.length, 2);
  assert.match(calls[1]?.path ?? "", /cursor=abc/);
});
