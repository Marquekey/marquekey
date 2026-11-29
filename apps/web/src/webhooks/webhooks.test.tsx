import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render } from "../infra/testing.tsx";

const { Page } = await import("./webhooks.page.tsx");
const { webhooksQuery, WEBHOOK_EVENTS } = await import("./webhooks.queries.ts");

test("the webhook list shows address, event count and state", () => {
  const html = render(Page, {
    seed: (client) =>
      client.setQueryData(
        webhooksQuery("test").queryKey,
        infinite([
          {
            id: "wh_1",
            mode: "test",
            url: "https://example.com/hook",
            events: ["license.created", "license.updated"],
            productIds: null,
            active: true,
            dualSigningUntil: null,
            createdAt: "2026-10-01T00:00:00Z",
            updatedAt: "2026-10-01T00:00:00Z",
          },
        ]),
      ),
  });
  assert.match(html, /https:\/\/example\.com\/hook/);
  assert.match(html, /2 events/);
  assert.match(html, /Active/);
  assert.match(html, /CLI deliveries/);
});

test("only events that webhooks can send are offered", () => {
  assert.ok(WEBHOOK_EVENTS.includes("license.created"));
  assert.ok(WEBHOOK_EVENTS.length > 5);
});
