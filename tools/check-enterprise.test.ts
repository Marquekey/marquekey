import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  APACHE_ONLY_ROOTS,
  findEnterpriseInApacheOnlyPackages,
  findMisplacedEnterpriseFiles,
  findUngatedEnterpriseRoutes,
} from "./check-enterprise.ts";

test("code of an entire enterprise feature outside enterprise/ fails", () => {
  assert.deepEqual(
    findMisplacedEnterpriseFiles(["apps/api/src/sso/sso.service.ts", "apps/web/src/scim/scim.page.tsx"]),
    ["apps/api/src/sso/sso.service.ts", "apps/web/src/scim/scim.page.tsx"],
  );
});

test("enterprise/ folders and core features pass", () => {
  assert.deepEqual(
    findMisplacedEnterpriseFiles([
      "apps/api/src/enterprise/sso/sso.service.ts",
      "apps/web/src/enterprise/scim/scim.page.tsx",
      "apps/api/src/capabilities/capabilities.service.ts",
      "apps/api/src/products/products.service.ts",
    ]),
    [],
  );
});

const ROUTES_FILE = "apps/api/src/enterprise/sso/sso.routes.ts";

test("an enterprise route without a literal capability in defineRoute fails", () => {
  const source = `const list = defineRoute({
  method: "get",
  path: "/v1/sso-connections",
  operationId: "ssoConnections.list",
  policy: requireCredential,
});
const byValue = defineRoute({ operationId: "ssoConnections.get", policy, capability: CAPABILITY });`;
  assert.deepEqual(findUngatedEnterpriseRoutes({ [ROUTES_FILE]: source }), [
    `${ROUTES_FILE}: ssoConnections.list`,
    `${ROUTES_FILE}: ssoConnections.get`,
  ]);
});

test("an enterprise route with a literal capability passes", () => {
  const source = `const create = defineRoute({
  method: "post",
  path: "/v1/sso-connections",
  operationId: "ssoConnections.create",
  summary: "a, (b)",
  policy: requireCredential,
  capability: "auth.sso",
});`;
  assert.deepEqual(findUngatedEnterpriseRoutes({ [ROUTES_FILE]: source }), []);
});

test("routes outside enterprise/ are not checked", () => {
  const source = `defineRoute({ operationId: "things.list" });`;
  assert.deepEqual(findUngatedEnterpriseRoutes({ "apps/api/src/things/things.routes.ts": source }), []);
});

test("no SDK, format, contracts or CLI file lives in or imports an enterprise folder (spec 04, 4.1)", () => {
  assert.deepEqual(
    findEnterpriseInApacheOnlyPackages({
      "packages/sdk-ts/src/enterprise/sso.ts": "export const sso = 1;",
      "packages/sdk-ts/src/client.ts": 'import { gate } from "../../../apps/api/src/enterprise/sso/sso.service.ts";',
      "packages/format/src/verify.ts": 'const brand = await import("@marquekey/api/enterprise/brands");',
      "packages/sdk-go/client.go": 'import (\n\t"fmt"\n\t"marquekey.com/server/enterprise/kms"\n)',
      "packages/sdk-py/src/marquekey/client.py": "from marquekey.enterprise import floating",
      "apps/cli/internal/output/output.go": 'import "github.com/marquekey/marquekey/apps/api/src/enterprise"',
      "apps/api/src/enterprise/sso/sso.service.ts": 'import { x } from "../../infra/x.ts";',
    }),
    [
      "packages/sdk-ts/src/enterprise/sso.ts: inside an enterprise folder",
      "packages/sdk-ts/src/client.ts: imports ../../../apps/api/src/enterprise/sso/sso.service.ts",
      "packages/format/src/verify.ts: imports @marquekey/api/enterprise/brands",
      "packages/sdk-go/client.go: imports marquekey.com/server/enterprise/kms",
      "packages/sdk-py/src/marquekey/client.py: imports marquekey/enterprise",
      "apps/cli/internal/output/output.go: imports github.com/marquekey/marquekey/apps/api/src/enterprise",
    ],
  );
});

test("the SDK, format, contracts and CLI of this tree hold no enterprise code", () => {
  const root = join(import.meta.dirname, "..");
  const files = execFileSync("git", ["ls-files", "-z", ...APACHE_ONLY_ROOTS], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
  assert.ok(files.length > 100);
  const sources = Object.fromEntries(files.map((file) => [file, readFileSync(join(root, file), "utf8")]));
  assert.deepEqual(findEnterpriseInApacheOnlyPackages(sources), []);
});
