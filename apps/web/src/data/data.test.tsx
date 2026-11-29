import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedDeferredMe, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./data.page.tsx");
const { exportsQuery, moveQuery } = await import("./data.queries.ts");
const { ReportView } = await import("./data.report.tsx");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const READY: import("./data.queries.ts").DataExport = {
  id: "exp_1",
  status: "ready",
  scope: "both",
  sha256: "a".repeat(64),
  expiresAt: "2026-10-09T10:00:00Z",
  createdAt: "2026-10-02T10:00:00Z",
};

test("a ready export can be downloaded and the import asks for its file", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(exportsQuery.queryKey, infinite([READY]));
    },
  });
  assert.match(html, /href="\/v1\/cloud\/exports\/exp_1\/download"/);
  assert.match(html, /Start export/);
  assert.match(html, /Check the data/);
  assert.doesNotMatch(html, /Move to self-hosted/);
});

test("in cloud a vendor that is moving sees the steps, the instances left and how to finish", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(exportsQuery.queryKey, infinite([READY]));
      client.setQueryData(moveQuery.queryKey, {
        status: "moving",
        url: "https://licenses.example.com",
        movedAt: null,
        hasChangedSource: true,
        pendingActivations: 3,
        finalExport: READY,
      });
    },
  });
  assert.match(html, /https:\/\/licenses\.example\.com/);
  assert.match(html, /Instances still on the old address:(?:\s|<!-- -->)*3/);
  assert.match(html, /Finish the move/);
  assert.doesNotMatch(html, />Cancel the move</);
});

test("while moving or after the move the import shows a notice instead of the form", () => {
  const moving = { status: "moving", movedAt: null };
  const moved = { status: "active", movedAt: "2026-10-05T10:00:00Z" };
  for (const state of [moving, moved]) {
    const html = render(Page, {
      seed: (client) => {
        seedMe(client);
        client.setQueryData(exportsQuery.queryKey, infinite([READY]));
        client.setQueryData(moveQuery.queryKey, {
          ...state,
          url: "https://licenses.example.com",
          hasChangedSource: false,
          pendingActivations: 0,
          finalExport: READY,
        });
      },
    });
    assert.match(html, /imports are closed|Imports stay closed/);
    assert.doesNotMatch(html, /Check the data/);
    assert.doesNotMatch(html, /Where the data comes from/);
  }
});

test("the import asks where the data comes from: Marquekey, a CSV or Keygen", () => {
  const html = render(Page, { seed: (client) => seedMe(client) });
  assert.match(html, /Where the data comes from/);
  assert.match(html, /CSV of licenses/);
  assert.match(html, />Keygen</);
});

test("without data portability a CSV or Keygen import says it needs the license", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(capabilitiesQuery.queryKey, {
        state: "valid",
        upgradeUrl: "",
        items: [
          {
            capability: "data.portability",
            tier: "enterprise",
            scope: "instance",
            status: "locked",
            limitKey: null,
            limit: null,
          },
        ],
      });
    },
  });
  assert.match(html, /Exporting needs a license with data portability/);
});

test("the report lists what was not imported with its reason, and the line of a bad row", () => {
  const html = render(() => (
    <ReportView
      report={{
        tables: { licenses: { rows: 4, skipped: 0 } },
        notImported: {
          roots: { rows: 2, reason: "secrets and trust never leave" },
          events: { rows: 0, reason: "audit" },
        },
        blockers: [{ code: "file_invalid", detail: "bad_date", line: 7, field: "expires_at" }],
      }}
    />
  ));
  assert.match(html, /Not imported/);
  assert.match(html, /secrets and trust never leave/);
  assert.doesNotMatch(html, /audit/);
  assert.match(html, /Line 7/);
  assert.match(html, /expires_at/);
});

test("the steps of the move mark what is done, what is next and what comes later", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(moveQuery.queryKey, {
        status: "moving",
        url: "https://licenses.example.com",
        movedAt: null,
        hasChangedSource: false,
        pendingActivations: 0,
        finalExport: READY,
      });
    },
  });
  assert.match(html, /Done: <\/span>Cloud froze/);
  assert.match(html, /aria-current="step"/);
  assert.match(html, /Next: /);
  assert.match(html, /Later: /);
  assert.doesNotMatch(html, /line-through/);
});

test("without a second factor the export, import and move are inside a disabled fieldset", () => {
  const html = render(Page, {
    seed: (client) => {
      seedDeferredMe(client);
      client.setQueryData(exportsQuery.queryKey, infinite([READY]));
    },
  });
  assert.match(html, /<fieldset disabled/);
});
