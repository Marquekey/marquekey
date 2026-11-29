import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./events.page.tsx");
const { eventsQuery, NO_EVENT_FILTERS } = await import("./events.queries.ts");

test("the event list shows when, what and the data of each event", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        eventsQuery(NO_EVENT_FILTERS).queryKey,
        infinite([
          {
            id: "evt_1",
            at: "2026-10-02T10:00:00Z",
            mode: "test",
            productId: null,
            actorType: "user",
            actorId: "usr_1",
            action: "license.created",
            licenseId: "lic_1",
            customerId: null,
            requestId: null,
            data: { licenseId: "lic_1" },
          },
        ]),
      );
    },
  });
  assert.match(html, /license\.created/);
  assert.match(html, /user usr_1/);
  assert.match(html, /Show data/);
});

test("an empty event list explains itself", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(eventsQuery(NO_EVENT_FILTERS).queryKey, infinite([]));
    },
  });
  assert.match(html, /No events/);
});
