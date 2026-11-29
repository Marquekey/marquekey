import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./activations.page.tsx");
const { eventsQuery, NO_EVENT_FILTERS } = await import("../events/events.queries.ts");
const { conflictEventsQuery, conflictsSince } = await import("./activations.model.ts");
const { LicenseInstances } = await import("./activations.instances.tsx");
const { usageQuery } = await import("../licenses/licenses.queries.ts");

function event(action: string, at: string, data: Record<string, unknown>, licenseId = "lic_1") {
  return {
    id: `${action}-${at}`,
    at,
    mode: "test",
    productId: "prod_1",
    actorType: "system",
    actorId: null,
    action,
    licenseId,
    customerId: null,
    requestId: null,
    data,
  };
}

test("the activation feed flags instances that saw a newer copy", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(
        eventsQuery({ ...NO_EVENT_FILTERS, action: "activation.*" }).queryKey,
        infinite([event("activation.epoch_conflict", "2026-10-02T10:00:00Z", { activationId: "act_1", epoch: 4 })]),
      );
      client.setQueryData(
        conflictEventsQuery(null, "activation.epoch_conflict", conflictsSince()).queryKey,
        infinite([event("activation.epoch_conflict", "2026-10-02T10:00:00Z", { activationId: "act_1", epoch: 4 })]),
      );
      client.setQueryData(conflictEventsQuery(null, "activation.takeover", conflictsSince()).queryKey, infinite([]));
    },
  });
  assert.match(html, /newer copy/);
  assert.match(html, /act_1/);
  assert.match(html, /href="\/licenses\/lic_1"/);
});

test("the instances of a license offer the action that fits each state", () => {
  const html = render(
    () => <LicenseInstances licenseId="lic_1" planId="plan_1" productId="prod_1" resellerId={null} />,
    {
      seed: (client) => {
        client.setQueryData(usageQuery("lic_1").queryKey, {
          from: "2026-10-01T00:00:00Z",
          to: "2026-10-31T00:00:00Z",
          current: {},
          limits: {},
          overLimit: [],
          maxUsageObserved: {},
          activations: [
            {
              activationId: "act_1",
              status: "active",
              reportedAt: "2026-10-02T00:00:00Z",
              source: "online",
              usage: { seats: 2 },
            },
            { activationId: "act_2", status: "deactivated", reportedAt: null, source: null, usage: {} },
          ],
        });
        client.setQueryData(
          eventsQuery({ ...NO_EVENT_FILTERS, licenseId: "lic_1", action: "activation.*" }).queryKey,
          infinite([
            event("activation.created", "2026-10-01T00:00:00Z", { activationId: "act_1", epoch: 1, hostname: "srv-1" }),
            event("activation.epoch_conflict", "2026-10-03T00:00:00Z", { activationId: "act_1", epoch: 5 }),
          ]),
        );
      },
    },
  );
  assert.match(html, /srv-1/);
  assert.match(html, /Accept new copy/);
  assert.match(html, /Deactivate/);
  assert.match(html, /Release place/);
});

test("the activation feed finds a conflict that is on the second page of the history", () => {
  const since = conflictsSince();
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(conflictEventsQuery(null, "activation.epoch_conflict", since).queryKey, {
        pages: [
          { data: [], nextCursor: "c1" },
          {
            data: [event("activation.epoch_conflict", "2026-10-02T10:00:00Z", { activationId: "act_9", epoch: 4 })],
            nextCursor: null,
          },
        ],
        pageParams: [null, "c1"],
      });
      client.setQueryData(conflictEventsQuery(null, "activation.takeover", since).queryKey, infinite([]));
    },
  });
  assert.match(html, /act_9/);
});
