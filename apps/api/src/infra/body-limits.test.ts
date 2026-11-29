import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { ROOT_FILE_MAX_BYTES } from "@marquekey/root-signing";
import { useHarness } from "./testing.ts";

const harness = useHarness("body_limits");

const SRC = join(import.meta.dir, "..");
const RESELLER = "rsl_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";
const LICENSE = "lic_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";

const JWS_ROUTES: [string, string, (text: string) => unknown][] = [
  ["POST", "/v1/instance/activate", (request) => ({ request })],
  ["POST", `/v1/licenses/${LICENSE}/offline-activations`, (request) => ({ request })],
  ["POST", `/v1/portal/licenses/${LICENSE}/offline`, (request) => ({ request })],
];

const BUNDLE_ROUTES: [string, string, (text: string) => unknown][] = [
  ["POST", "/v1/marquekey-license/install", (bundle) => ({ bundle })],
  ["POST", `/v1/resellers/${RESELLER}/emission-reports`, (bundle) => ({ bundle })],
];

const PRODUCT = "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9";

const ROOT_FILE_ROUTES: [string, string, (text: string) => unknown][] = [
  ["POST", `/v1/products/${PRODUCT}/modes/test/root/import`, (file) => ({ file })],
  ["POST", `/v1/products/${PRODUCT}/modes/test/root/chain`, (file) => ({ file })],
  ["POST", "/v1/products/restore", (file) => ({ slug: "restored", name: "Restored", roots: [file, file] })],
];

const Q4_FILES = [
  "app.ts",
  "trials/trials.routes.ts",
  "portal/portal.routes.ts",
  "enterprise/resellers/resellers.schemas.ts",
  "enterprise/distribution/distribution.schemas.ts",
  "trust/trust.schemas.ts",
  "enterprise/airgap/airgap.service.ts",
  "license/license.routes.ts",
  "enterprise/emission-reports/emission-reports.schemas.ts",
];

const LOOSE_LIMIT = /\b(65_?536|98_?304|196_?608|294_?928)\b/;

function codeOf(json: unknown): string | undefined {
  return (json as { code?: string } | null)?.code;
}

test("every route that takes a JWS accepts one at the format limit in its body (PQ 12.4)", async () => {
  for (const [method, path, bodyOf] of JWS_ROUTES) {
    const response = await harness.request(null, method, path, bodyOf("x".repeat(FORMAT_LIMITS.jwsBytes)));
    expect([path, response.status, codeOf(response.json)]).not.toEqual([path, 413, "payload_too_large"]);
  }
});

test("every route that takes a bundle accepts one at the format limit and refuses a larger body (PQ 12.4)", async () => {
  for (const [method, path, bodyOf] of BUNDLE_ROUTES) {
    const atLimit = await harness.request(null, method, path, bodyOf("x".repeat(FORMAT_LIMITS.bundleBytes)));
    expect([path, atLimit.status]).not.toEqual([path, 413]);
    const over = await harness.request(null, method, path, bodyOf("x".repeat(FORMAT_LIMITS.bundleBytes + 32 * 1024)));
    expect([path, over.status, codeOf(over.json)]).toEqual([path, 413, "payload_too_large"]);
  }
});

test("no JWS or bundle limit of inventory row Q4 is a loose number (PQ 6.9)", async () => {
  for (const file of Q4_FILES) {
    const text = await readFile(join(SRC, file), "utf8");
    expect([file, LOOSE_LIMIT.test(text)]).toEqual([file, false]);
  }
});

test("the routes that take .mkroot files accept the largest root file and refuse a larger body (PQ 7.2, 12.4)", async () => {
  for (const [method, path, bodyOf] of ROOT_FILE_ROUTES) {
    const atLimit = await harness.request(null, method, path, bodyOf("x".repeat(ROOT_FILE_MAX_BYTES)));
    expect([path, atLimit.status]).not.toEqual([path, 413]);
    const over = await harness.request(null, method, path, bodyOf("x".repeat(ROOT_FILE_MAX_BYTES + 32 * 1024)));
    expect([path, over.status, codeOf(over.json)]).toEqual([path, 413, "payload_too_large"]);
  }
});
