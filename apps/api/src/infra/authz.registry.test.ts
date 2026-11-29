import { expect, test } from "bun:test";
import { AUTHZ_MATRIX, discoverAuthzMatrix } from "./authz.registry.ts";

test("an authz matrix inside a feature folder joins the registry without editing a central file", async () => {
  expect(await discoverAuthzMatrix(new URL("./testdata/discovery/", import.meta.url))).toEqual({
    "gadgets.list": { scope: "gadgets:read" },
  });
});

test("two features that declare the same operationId fail", async () => {
  await expect(discoverAuthzMatrix(new URL("./testdata/duplicate-authz/", import.meta.url))).rejects.toThrow(
    "beta/beta.authz.ts declares shared.read, already declared by another matrix",
  );
});

test("the authz registry of the API is what discovery finds in its own feature folders", async () => {
  expect(AUTHZ_MATRIX).toEqual(await discoverAuthzMatrix());
});
