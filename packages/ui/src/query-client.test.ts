import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "./api-error.ts";
import { createAppQueryClient } from "./query-client.ts";

test("a finished mutation leaves the MutationCache, so a secret in its variables or result is not kept", async () => {
  const client = createAppQueryClient();
  const mutation = client.getMutationCache().build(client, {
    mutationFn: async (secret: string) => ({ licenseKey: secret }),
  });
  await mutation.execute("mk_live_secret");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(client.getMutationCache().getAll().length, 0);
});

test("a query or a mutation that answers 401 reports the expired session and other errors do not", async () => {
  let expired = 0;
  const client = createAppQueryClient({ onSessionExpired: () => expired++ });
  const fail = (error: Error) => () => Promise.reject(error);
  await client.fetchQuery({ queryKey: ["a"], queryFn: fail(new ApiError(401, {})), retry: false }).catch(() => null);
  await client
    .getMutationCache()
    .build(client, { mutationFn: fail(new ApiError(401, { code: "unauthenticated" })) })
    .execute(undefined)
    .catch(() => null);
  assert.equal(expired, 2);
  await client
    .fetchQuery({ queryKey: ["b"], queryFn: fail(new ApiError(401, { code: "reauth_required" })), retry: false })
    .catch(() => null);
  await client.fetchQuery({ queryKey: ["c"], queryFn: fail(new ApiError(500, {})), retry: false }).catch(() => null);
  assert.equal(expired, 2);
});

test("a custom expiry predicate replaces the default one", async () => {
  let expired = 0;
  const client = createAppQueryClient({
    onSessionExpired: () => expired++,
    isExpired: (error) => error instanceof ApiError && error.code === "invalid_token",
  });
  const fail = (error: Error) => () => Promise.reject(error);
  await client
    .fetchQuery({ queryKey: ["a"], queryFn: fail(new ApiError(401, { code: "invalid_token" })), retry: false })
    .catch(() => null);
  await client.fetchQuery({ queryKey: ["b"], queryFn: fail(new ApiError(401, {})), retry: false }).catch(() => null);
  assert.equal(expired, 1);
});
