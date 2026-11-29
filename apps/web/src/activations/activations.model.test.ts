import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppEvent } from "../events/events.queries.ts";
import type { LicenseUsage } from "../licenses/licenses.queries.ts";
import { describeInstances } from "./activations.model.ts";

function event(action: string, at: string, data: Record<string, unknown>): AppEvent {
  return {
    id: `${action}-${at}`,
    at,
    mode: "test",
    productId: null,
    actorType: "system",
    actorId: null,
    action,
    licenseId: "lic_1",
    customerId: null,
    requestId: null,
    data,
  };
}

const USAGE: LicenseUsage["activations"] = [
  {
    activationId: "act_1",
    status: "active",
    reportedAt: "2026-10-02T00:00:00Z",
    source: "online",
    usage: { seats: 3 },
  },
  { activationId: "act_2", status: "deactivated", reportedAt: null, source: null, usage: {} },
];

test("hostname and epoch come from the creation event", () => {
  const [first] = describeInstances(USAGE, [
    event("activation.created", "2026-10-01T00:00:00Z", { activationId: "act_1", epoch: 4, hostname: "srv-1" }),
  ]);
  assert.equal(first?.hostname, "srv-1");
  assert.equal(first?.epoch, 4);
  assert.equal(first?.conflictEpoch, null);
});

test("an epoch conflict stays pending until a takeover replaces the activation", () => {
  const conflict = event("activation.epoch_conflict", "2026-10-03T00:00:00Z", { activationId: "act_1", epoch: 9 });
  assert.equal(describeInstances(USAGE, [conflict])[0]?.conflictEpoch, 9);
  const takeover = event("activation.takeover", "2026-10-04T00:00:00Z", {
    activationId: "act_3",
    previousActivationId: "act_1",
  });
  assert.equal(describeInstances(USAGE, [conflict, takeover])[0]?.conflictEpoch, null);
});

test("a deactivated instance reports how it was deactivated", () => {
  const [, second] = describeInstances(USAGE, [
    event("activation.deactivated", "2026-10-03T00:00:00Z", { activationId: "act_2", via: "lost" }),
  ]);
  assert.equal(second?.deactivatedVia, "lost");
});

test("pending conflicts list each activation once and skip replaced ones", async () => {
  const { pendingConflicts } = await import("./activations.model.ts");
  const events = [
    event("activation.epoch_conflict", "2026-10-01T00:00:00Z", { activationId: "a", epoch: 2 }),
    event("activation.epoch_conflict", "2026-10-02T00:00:00Z", { activationId: "a", epoch: 3 }),
    event("activation.epoch_conflict", "2026-10-02T00:00:00Z", { activationId: "b", epoch: 5 }),
    event("activation.takeover", "2026-10-03T00:00:00Z", { activationId: "c", previousActivationId: "b" }),
  ];
  const pending = pendingConflicts(events);
  assert.deepEqual(
    pending.map((item) => [item.activationId, item.epoch]),
    [["a", 3]],
  );
});
