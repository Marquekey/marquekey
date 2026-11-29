import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../../infra/testing.tsx";

const { Page } = await import("./ha.page.tsx");
const { haCheckQuery, haNodesQuery } = await import("./ha.queries.ts");
const { capabilitiesQuery } = await import("../../capabilities/capabilities.queries.ts");

const NODE: import("./ha.queries.ts").HaNode = {
  id: "node_1",
  hostname: "mk-1",
  version: "1.2.0",
  roles: ["api", "worker"],
  startedAt: "2026-11-01T10:00:00Z",
  lastSeenAt: "2026-11-07T10:00:00Z",
  isStale: false,
};

function seeded(status: "enabled" | "locked") {
  return (client: Parameters<NonNullable<Parameters<typeof render>[1]>["seed"] & object>[0]) => {
    client.setQueryData(capabilitiesQuery.queryKey, {
      items: [
        { capability: "instance.ha", status, tier: "enterprise", scope: "instance", limitKey: null, limit: null },
      ],
      upgradeUrl: "https://example.test/upgrade",
      state: "valid",
    });
    client.setQueryData(haNodesQuery.queryKey, [
      NODE,
      { ...NODE, id: "node_2", hostname: "mk-2", version: "1.1.0", isStale: true },
    ]);
    client.setQueryData(haCheckQuery.queryKey, {
      isHealthy: false,
      liveApiNodes: 1,
      requiredApiNodes: 2,
      liveWorkerNodes: 2,
      requiredWorkerNodes: 1,
      isDatabaseWritable: true,
      areBackupsCurrent: false,
      lastBackupAt: null,
    });
  };
}

test("the panel lists the nodes and what the failover still needs", () => {
  const html = render(Page, { seed: seeded("enabled") });
  assert.match(html, /mk-1/);
  assert.match(html, /Silent/);
  assert.match(html, /Not ready/);
  assert.match(html, /1 of 2 required/);
  assert.match(html, /No backup yet/);
  assert.match(html, /different versions/);
});

test("locked, the panel is replaced by the lock", () => {
  const html = render(Page, { seed: seeded("locked") });
  assert.match(html, /is an Enterprise feature/);
  assert.doesNotMatch(html, /mk-1/);
});
