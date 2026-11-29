import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render } from "../infra/testing.tsx";
import type { Plan } from "../plans/plans.queries.ts";
import type { Meter } from "./meters.queries.ts";

const { Page, MetersBody } = await import("./meters.page.tsx");
const { MeterDialog } = await import("./meters.dialogs.tsx");
const { metersQuery } = await import("./meters.queries.ts");
const { storeSettingsQuery } = await import("../sales/sales.queries.ts");
const { plansQuery } = await import("../plans/plans.queries.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const meter: Meter = {
  id: "mtr_1",
  productId: "prod_1",
  key: "seats",
  labels: { en: "Seats" },
  unitLabels: { en: "seat" },
  billingMode: "true_up",
  includedDefault: 10,
  unitAmount: 500,
  minQuantity: 0,
  maxQuantity: null,
  adjustNextPeriod: true,
  billFinalPeriod: true,
  holdOnDispute: false,
  floorFromLimit: false,
  status: "active",
  plansLimiting: 2,
  createdAt: "2026-10-01T00:00:00Z",
  archivedAt: null,
};

function capability(status: "enabled" | "locked") {
  return {
    state: "valid",
    upgradeUrl: "https://example.test/pricing",
    items: [
      {
        capability: "usage.metering",
        tier: "enterprise",
        scope: "vendor",
        status,
        limitKey: null,
        limit: null,
      },
    ],
  };
}

function seedBody(client: QueryClient, items: Meter[], status: "enabled" | "locked" = "enabled", plans: Plan[] = []) {
  client.setQueryData(metersQuery("test", "prod_1").queryKey, infinite(items));
  client.setQueryData(storeSettingsQuery("prod_1").queryKey, { currency: "usd", updatedAt: "2026-10-01" } as never);
  client.setQueryData(plansQuery("prod_1", false).queryKey, infinite(plans));
  client.setQueryData(capabilitiesQuery.queryKey, capability(status) as never);
}

test("without a selected product the page asks to choose one", () => {
  assert.match(render(Page), /Choose a product/);
});

test("the list shows the name, key, included units, price and status of each meter", () => {
  const html = render(() => <MetersBody productId="prod_1" />, {
    seed: (client) =>
      seedBody(client, [
        meter,
        {
          ...meter,
          id: "mtr_2",
          key: "servers",
          labels: {},
          unitAmount: null,
          includedDefault: null,
          plansLimiting: 0,
        },
        { ...meter, id: "mtr_3", key: "gb", labels: { en: "Storage" }, status: "archiving" },
      ]),
  });
  assert.match(html, /Seats/);
  assert.match(html, /seats/);
  assert.match(html, /\$5\.00 per unit and month/);
  assert.match(html, /Measure only/);
  assert.match(html, /No plan limits it/);
  assert.match(html, /Closing/);
  assert.match(html, /Actions for Seats/);
});

test("an empty list explains what a meter is for", () => {
  const html = render(() => <MetersBody productId="prod_1" />, { seed: (client) => seedBody(client, []) });
  assert.match(html, /No meters in this mode/);
});

const plan = (name: string, limits: Record<string, number>): Plan =>
  ({ id: name, name, kind: "license", limits, isSystem: false }) as Plan;

test("the editor names the plans that do not limit the key, and stays quiet when all of them do", () => {
  const dialog = () => (
    <MeterDialog productId="prod_1" currency="usd" meter={meter} open existingKeys={[]} onClose={() => undefined} />
  );
  const some = render(dialog, {
    seed: (client) => seedBody(client, [], "enabled", [plan("Starter", {}), plan("Pro", { seats: 10 })]),
  });
  assert.match(some, /These plans do not limit/);
  assert.match(some, /Starter/);
  assert.doesNotMatch(some, /Pro<\/span>/);
  const all = render(dialog, { seed: (client) => seedBody(client, [], "enabled", [plan("Pro", { seats: 10 })]) });
  assert.doesNotMatch(all, /These plans do not limit/);
});

test("the editor locks the price field without usage metering and warns when no plan limits the key", () => {
  const dialog = () => (
    <MeterDialog
      productId="prod_1"
      currency="usd"
      meter={{ ...meter, plansLimiting: 0 }}
      open
      existingKeys={[]}
      onClose={() => undefined}
    />
  );
  const locked = render(dialog, { seed: (client) => seedBody(client, [], "locked", [plan("Starter", {})]) });
  assert.match(locked, /needs a license with usage metering/);
  assert.match(locked, /These plans do not limit/);
  assert.match(locked, /disabled=""[^>]*placeholder="Measure only"|placeholder="Measure only"[^>]*disabled=""/);
  const open = render(dialog, { seed: (client) => seedBody(client, [], "enabled") });
  assert.doesNotMatch(open, /needs a license with usage metering/);
  assert.match(open, /Leave empty to only measure and export/);
});

test("the editor never names a reseller plan among the plans that do not limit the key", () => {
  const html = render(
    () => (
      <MeterDialog productId="prod_1" currency="usd" meter={meter} open existingKeys={[]} onClose={() => undefined} />
    ),
    {
      seed: (client) =>
        seedBody(client, [], "enabled", [plan("Starter", {}), { ...plan("Resale", {}), kind: "reseller" }]),
    },
  );
  assert.match(html, /Starter/);
  assert.doesNotMatch(html, /Resale/);
});
