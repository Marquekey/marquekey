import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ComponentType } from "react";
import type { Capability } from "../capabilities/capabilities.queries.ts";
import { render } from "../infra/testing.tsx";

const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const LOCK = /is an Enterprise feature/;

interface Screen {
  file: string;
  capability: Capability | null;
  lockedMarker: RegExp;
}

const SCREENS: Screen[] = [
  { file: "airgap/airgap.page.tsx", capability: "activations.airgapped", lockedMarker: /does not include air-gapped/ },
  { file: "audit/audit.page.tsx", capability: "audit.advanced", lockedMarker: LOCK },
  { file: "brands/brands.page.tsx", capability: "brands.multiple", lockedMarker: LOCK },
  { file: "distribution/distribution.page.tsx", capability: "resellers.brands", lockedMarker: LOCK },
  { file: "environments/environments.page.tsx", capability: "products.environments", lockedMarker: LOCK },
  { file: "ha/ha.page.tsx", capability: "instance.ha", lockedMarker: LOCK },
  { file: "kms/kms.page.tsx", capability: "trust.kms", lockedMarker: /Without the license you cannot add keys/ },
  { file: "reports/reports.page.tsx", capability: "reports.advanced", lockedMarker: LOCK },
  { file: "resellers/resellers.page.tsx", capability: "resellers.issuers", lockedMarker: /does not include resellers/ },
  { file: "roles/roles.page.tsx", capability: "auth.productRoles", lockedMarker: LOCK },
  { file: "scim/scim.page.tsx", capability: "auth.sso", lockedMarker: LOCK },
  { file: "siem/siem.page.tsx", capability: "events.siem", lockedMarker: LOCK },
  { file: "sso/sso.page.tsx", capability: "auth.sso", lockedMarker: LOCK },
  { file: "sso/sso.confirm.page.tsx", capability: null, lockedMarker: LOCK },
  { file: "sso/sso.discover.page.tsx", capability: null, lockedMarker: LOCK },
  { file: "sso/sso.error.page.tsx", capability: null, lockedMarker: LOCK },
  { file: "sso/sso.link.page.tsx", capability: null, lockedMarker: LOCK },
  { file: "sso/sso.vendor.page.tsx", capability: null, lockedMarker: LOCK },
  { file: "trust/rotation.page.tsx", capability: "trust.rotation", lockedMarker: LOCK },
];

function seedLicense(capability: Capability, status: "enabled" | "locked") {
  return (client: Parameters<NonNullable<Parameters<typeof render>[1]>["seed"] & object>[0]) => {
    client.setQueryData(capabilitiesQuery.queryKey, {
      items: [{ capability, status, tier: "enterprise", scope: "vendor", limitKey: null, limit: null }],
      upgradeUrl: "https://example.test/upgrade",
      state: "valid",
    });
  };
}

test("every registered enterprise screen is in the table", () => {
  const root = import.meta.dirname;
  const found = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      readdirSync(join(root, entry.name))
        .filter((name) => name.endsWith(".page.tsx"))
        .map((name) => `${entry.name}/${name}`),
    )
    .sort();
  assert.deepEqual(found, SCREENS.map((screen) => screen.file).sort());
});

for (const screen of SCREENS.filter((entry) => entry.capability !== null)) {
  const capability = screen.capability as Capability;
  test(`${screen.file} without the license says so and with it does not`, async () => {
    const { Page } = (await import(`./${screen.file}`)) as { Page: ComponentType };
    const locked = render(Page, { seed: seedLicense(capability, "locked") });
    assert.match(locked, screen.lockedMarker, `${screen.file} locked`);
    const enabled = render(Page, { seed: seedLicense(capability, "enabled") });
    assert.doesNotMatch(enabled, screen.lockedMarker, `${screen.file} enabled`);
    assert.doesNotMatch(enabled, LOCK, `${screen.file} enabled`);
  });
}

for (const screen of SCREENS.filter((entry) => entry.capability === null)) {
  test(`${screen.file} is a sign-in step and does not depend on the license`, async () => {
    const mod = (await import(`./${screen.file}`)) as { route: string; nav?: unknown };
    assert.equal(mod.nav, undefined);
    assert.match(mod.route, /^\/sso/);
  });
}

test("no two pages of the dashboard share a route", () => {
  const root = join(import.meta.dirname, "..");
  const routes: string[] = [];
  const scan = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== "enterprise") {
        scan(join(dir, entry.name));
      } else if (entry.isDirectory() || entry.name.endsWith(".page.tsx")) {
        if (entry.isDirectory()) {
          scan(join(dir, entry.name));
        } else {
          const source = readFileSync(join(dir, entry.name), "utf8");
          const route = source.match(/export const route = "([^"]+)"/)?.[1];
          if (route) {
            routes.push(route);
          }
        }
      }
    }
  };
  scan(root);
  assert.deepEqual(
    routes.filter((route, index) => routes.indexOf(route) !== index),
    [],
  );
});
