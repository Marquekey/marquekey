import { expect, test } from "bun:test";
import { useHarness } from "../infra/testing.ts";

const harness = useHarness("locales");

test("anyone reads the languages of the release", async () => {
  const response = await harness.request(null, "GET", "/v1/locales");
  expect(response.status).toBe(200);
  const body = response.json as { default: string; available: { code: string }[] };
  expect(body.default).toBe("en");
  expect(body.available.map((locale) => locale.code)).toEqual(["en", "es", "pt-BR"]);
  expect(response.headers.get("content-language")).toBe("en");
});

test("the language of the response follows Accept-Language", async () => {
  const response = await harness.request(null, "GET", "/v1/locales", undefined, {
    headers: { "accept-language": "pt-BR,pt;q=0.9" },
  });
  expect(response.headers.get("content-language")).toBe("pt-BR");
});
