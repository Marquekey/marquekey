import { afterEach, expect, mock, test } from "bun:test";
import { i18n } from "@lingui/core";
import { ApiError } from "./api-error.ts";

mock.module("@lingui/core/macro", () => ({
  msg: (strings: TemplateStringsArray) => ({ id: strings[0], message: strings[0] }),
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace("#", String(count)),
}));

const { createStoreClient } = await import("./store-client.ts");

i18n.loadAndActivate({ locale: "en", messages: {} });

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function failing(status: number, problem: Record<string, unknown>) {
  globalThis.fetch = (async () => Response.json(problem, { status })) as unknown as typeof fetch;
  const { api } = createStoreClient({ apiPath: (path) => path, isTest: () => false });
  return api("POST", "/v1/store/acme/checkout", {}).catch((error: unknown) => error as ApiError);
}

test("a buyer never reads that the vendor is suspended: a stopped sale is not available right now", async () => {
  const suspended = (await failing(403, {
    code: "vendor_suspended",
    message: "This vendor is suspended",
    nextStep: "Contact the operator of the instance",
  })) as ApiError;
  expect(suspended).toBeInstanceOf(ApiError);
  expect([suspended.message, suspended.code, suspended.status]).toEqual([
    "Not available right now",
    "vendor_suspended",
    403,
  ]);
  const stopped = (await failing(409, {
    code: "checkout_unavailable",
    message: "Buying is not available",
  })) as ApiError;
  expect(stopped.message).toBe("Not available right now");
});

test("any other error keeps the message of the server", async () => {
  const other = (await failing(409, { code: "store_disabled", message: "The store is closed" })) as ApiError;
  expect(other.message).toBe("The store is closed");
});

test("a gateway answer without a problem code reads as no connection and one with a code keeps its own", async () => {
  for (const status of [502, 503, 504]) {
    const gateway = (await failing(status, {})) as ApiError;
    expect([gateway.code, gateway.status]).toEqual(["network_error", 0]);
    expect(gateway.message).toContain("could not reach the server");
  }
  const down = (await failing(503, { code: "store_disabled", message: "The store is closed" })) as ApiError;
  expect([down.code, down.status]).toEqual(["store_disabled", 503]);
});
