import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiError } from "@marquekey/ui/api-error.ts";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render } from "../infra/testing.tsx";

const { UpdateBanner } = await import("./updates.banner.tsx");
const { Page, UpdateSection } = await import("./updates.page.tsx");
const { updateHistoryQuery, updatesQuery } = await import("./updates.queries.ts");
type Updates = import("./updates.queries.ts").InstanceUpdates;

function updates(overrides: Partial<Updates> = {}): Updates {
  return {
    version: "1.2.0",
    configured: true,
    available: {
      version: "1.4.0",
      notes: "Faster checks",
      releasedAt: "2026-11-15T10:00:00Z",
      priority: "standard",
      minimumVersion: "1.0.0",
    },
    panel: { available: true, reason: null },
    updateCommand: "sudo marquekey-admin update --version 1.4.0",
    minimumUpdateCommand: "sudo marquekey-admin update --version 1.0.0",
    resumeCommand: "sudo marquekey-admin update --resume",
    pollSeconds: 5,
    current: null,
    ...overrides,
  };
}

const current = (overrides: Partial<NonNullable<Updates["current"]>>): NonNullable<Updates["current"]> => ({
  id: "iupd_1",
  fromVersion: "1.2.0",
  toVersion: "1.4.0",
  source: "panel",
  status: "running",
  step: "backing_up",
  failureCode: null,
  failureMessage: null,
  warnings: [],
  createdAt: "2026-11-15T10:00:00Z",
  startedAt: "2026-11-15T10:00:01Z",
  finishedAt: null,
  stuck: false,
  ...overrides,
});

function seeded(data: Updates) {
  return (client: QueryClient) => {
    client.setQueryData(updatesQuery.queryKey, data);
    client.setQueryData(updateHistoryQuery.queryKey, infinite([]) as never);
  };
}

test("the banner of a standard release has no tag and a Dismiss, and security or urgent show their tag and no Dismiss", () => {
  const standard = render(UpdateBanner, { seed: seeded(updates()) });
  assert.match(standard, /Version <span[^>]*>1\.4\.0<\/span> is available/);
  assert.match(standard, /aria-label="Dismiss"/);
  assert.doesNotMatch(standard, /Security|Urgent/);
  for (const [priority, label, hint] of [
    ["security", "Security", "This release fixes a security issue. Update soon."],
    ["urgent", "Urgent", "This release fixes a serious problem. Update soon."],
  ] as const) {
    const available = { ...updates().available, priority } as Updates["available"];
    const html = render(UpdateBanner, { seed: seeded(updates({ available })) });
    assert.match(html, new RegExp(`title="${hint}"[^>]*>${label}`));
    assert.doesNotMatch(html, /aria-label="Dismiss"/);
  }
  assert.equal(render(UpdateBanner, { seed: seeded(updates({ available: null })) }), "");
});

test("the banner shows only to the operator of the instance", () => {
  const layout = readFileSync(new URL("../infra/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /\{me\.user\.isInstanceOperator && <UpdateBanner \/>\}/);
});

test("each reason shows its text and keeps the version and the priority in view", () => {
  const cases: [Updates["panel"]["reason"], RegExp][] = [
    ["no_host_unit", /Update from the server&#x27;s console[\s\S]*update --version 1\.4\.0/],
    ["external_database", /Update from the server&#x27;s console/],
    ["ha", /Follow the update procedure for HA/],
    ["postgres_major_changed", /This version needs a new major version of Postgres/],
    ["below_minimum_version", /Update to 1\.0\.0 first[\s\S]*update --version 1\.0\.0/],
    ["disabled", /Update checks are turned off/],
  ];
  for (const [reason, text] of cases) {
    const available = { ...updates().available, priority: "security" } as Updates["available"];
    const html = render(UpdateSection, { seed: seeded(updates({ panel: { available: false, reason }, available })) });
    assert.match(html, text);
    assert.match(html, /1\.4\.0/);
    assert.match(html, />Security/);
    assert.match(html, /<button[^>]*disabled=""[^>]*>Update<\/button>/);
  }
  const notConfigured = render(UpdateSection, {
    seed: seeded(updates({ available: null, panel: { available: false, reason: "not_configured" } })),
  });
  assert.match(notConfigured, /Updates aren&#x27;t configured for this installation/);
  const ready = render(UpdateSection, { seed: seeded(updates()) });
  assert.doesNotMatch(ready, /<button[^>]*disabled=""[^>]*>Update<\/button>/);
});

test("the progress shows the waiting spinner, the steps, the rollback, stuck and rollback_failed with the resume command", () => {
  const pending = render(UpdateSection, {
    seed: seeded(updates({ current: current({ status: "pending", step: null }) })),
  });
  assert.match(pending, /Waiting for the server to pick up the update/);
  assert.match(pending, /<button[^>]*disabled=""[^>]*>Update<\/button>/);
  const running = render(UpdateSection, { seed: seeded(updates({ current: current({}) })) });
  assert.match(running, /Downloading[\s\S]*Backing up the database[\s\S]*Updating the database/);
  assert.match(running, /aria-current="step"[^>]*>[\s\S]*?Backing up the database/);
  const rolling = render(UpdateSection, { seed: seeded(updates({ current: current({ step: "rolling_back" }) })) });
  assert.match(rolling, /Rolling back/);
  const stuck = render(UpdateSection, { seed: seeded(updates({ current: current({ stuck: true }) })) });
  assert.match(stuck, /The update stopped responding\. Run this on the server:[\s\S]*update --resume/);
  const failed = render(UpdateSection, {
    seed: seeded(updates({ current: current({ status: "failed", failureCode: "rollback_failed" }) })),
  });
  assert.match(failed, /the previous version couldn&#x27;t start\. Run this on the server:[\s\S]*update --resume/);
  assert.match(failed, /<button[^>]*disabled=""[^>]*>Update<\/button>/);
  assert.match(stuck, /<button[^>]*disabled=""[^>]*>Update<\/button>/);
});

test("while the server is stopped during an update the page says it is restarting", () => {
  const html = render(UpdateSection, {
    seed: (client) => {
      seeded(updates({ current: current({ step: "migrating" }) }))(client);
      const query = client.getQueryCache().find({ queryKey: updatesQuery.queryKey });
      query?.setState({ status: "error", error: new ApiError(0, { code: "network_error" }), fetchStatus: "idle" });
    },
  });
  assert.match(html, /Marquekey is restarting\. This page continues when it&#x27;s back\./);
});

test("the page shows the history with the result and the warnings of each update", () => {
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(updatesQuery.queryKey, updates({ available: null }));
      client.setQueryData(
        updateHistoryQuery.queryKey,
        infinite([
          current({ status: "succeeded", step: "started", warnings: ["offsite_backup_failed"], source: "console" }),
          current({ id: "iupd_2", status: "failed", step: null, failureCode: "host_unreachable" }),
        ]) as never,
      );
    },
  });
  assert.match(html, /1\.2\.0 to 1\.4\.0/);
  assert.match(html, /Updated/);
  assert.match(html, /The encrypted backup before the update failed/);
  assert.match(html, /Nobody picked up the update on the server/);
  assert.match(html, /This is the newest version\./);
});
