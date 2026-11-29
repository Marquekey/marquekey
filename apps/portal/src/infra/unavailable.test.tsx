import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@marquekey/ui/api-error.ts";
import { render } from "./testing.tsx";

const { Unavailable } = await import("./unavailable.tsx");

test("a network failure says the server could not be reached instead of the status", () => {
  const html = render(() => <Unavailable error={new ApiError(0, { code: "network_error" })} />);
  assert.match(html, /Could not reach the server/);
  assert.doesNotMatch(html, /status 0/);
});
