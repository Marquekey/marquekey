import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_FILTERS, requestLogsPath } from "./request-logs.queries.ts";

test("the request logs path carries only the filters that have a value", () => {
  assert.equal(requestLogsPath(NO_FILTERS), "/v1/dev/request-logs");
  assert.equal(
    requestLogsPath({ ...NO_FILTERS, statusClass: "4xx", route: " /v1/licenses " }),
    "/v1/dev/request-logs?statusClass=4xx&route=%2Fv1%2Flicenses",
  );
});
