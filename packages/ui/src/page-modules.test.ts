import assert from "node:assert/strict";
import { test } from "node:test";
import { collectPages } from "./page-modules.ts";

const Page = () => null;

test("returns the pages sorted by file with their paths", () => {
  const pages = collectPages({
    "./b/b.page.tsx": { route: "/b", Page },
    "./a/a.page.tsx": { route: "/a", Page },
  });
  assert.deepEqual(
    pages.map((page) => [page.file, page.path]),
    [
      ["./a/a.page.tsx", "/a"],
      ["./b/b.page.tsx", "/b"],
    ],
  );
});

test("rejects a route that does not start with a slash", () => {
  assert.throws(() => collectPages({ "./a/a.page.tsx": { route: "a", Page } }), /must be a path/);
});

test("rejects a module without a component", () => {
  assert.throws(
    () => collectPages({ "./a/a.page.tsx": { route: "/a", Page: undefined as never } }),
    /must be a component/,
  );
});

test("rejects two pages that claim the same route", () => {
  assert.throws(
    () =>
      collectPages({
        "./a/a.page.tsx": { route: "/x", Page },
        "./b/b.page.tsx": { route: "/x", Page },
      }),
    /already used by \.\/a\/a\.page\.tsx/,
  );
});
