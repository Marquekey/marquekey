import { expect, test } from "bun:test";
import { useHarness } from "../infra/testing.ts";
import { readVectors } from "./vectors.ts";

const harness = useHarness("dev");

test("GET /v1/dev/vectors serves every vector file without credentials and honors If-None-Match", async () => {
  const first = await harness.request(null, "GET", "/v1/dev/vectors");
  expect(first.status).toBe(200);
  const download = first.json as { version: string; files: Record<string, { vectors?: unknown[] }> };
  expect(download.version).toBe("v1");
  expect(Object.keys(download.files)).toContain("index.json");
  expect(Object.keys(download.files)).toContain("keys.json");
  const local = await readVectors();
  expect(Object.keys(download.files)).toEqual(Object.keys(local.body.files));
  expect(Object.keys(download.files).filter((path) => path.startsWith("valid/")).length).toBeGreaterThan(0);

  const etag = first.headers.get("etag") ?? "";
  expect(etag).toBe(local.etag);
  const second = await harness.request(null, "GET", "/v1/dev/vectors", undefined, {
    headers: { "if-none-match": etag },
  });
  expect(second.status).toBe(304);
});
