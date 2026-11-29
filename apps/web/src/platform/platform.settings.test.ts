import assert from "node:assert/strict";
import { test } from "node:test";
import "../infra/testing.tsx";
import type { Setting } from "./platform.settings.tsx";

const { parsedDraft } = await import("./platform.settings.tsx");

const RETENTION = {
  name: "activations.ipRetentionDays",
  label: "IP retention",
  group: "Activations",
  value: 30,
  default: 30,
  isDefault: true,
  isReadOnly: false,
  isPlanControlled: false,
  schema: { type: "integer", minimum: 1, maximum: 90 },
} satisfies Setting;

test("a number outside the range of its setting is not a value, so the field is marked", () => {
  assert.deepEqual(parsedDraft(RETENTION, "45"), { value: 45 });
  assert.equal(parsedDraft(RETENTION, "91"), null);
  assert.equal(parsedDraft(RETENTION, "0"), null);
  assert.equal(parsedDraft(RETENTION, ""), null);
  assert.equal(parsedDraft(RETENTION, "abc"), null);
});

test("a decimal in a whole number setting and a list outside its bounds are not values", () => {
  assert.equal(parsedDraft(RETENTION, "4.5"), null);
  const ports = {
    ...RETENTION,
    name: "webhooks.allowedPorts",
    value: [443],
    default: [443],
    schema: { type: "array", minItems: 1, maxItems: 2, items: { type: "integer", minimum: 1, maximum: 65_535 } },
  } satisfies Setting;
  assert.deepEqual(parsedDraft(ports, "443, 8443"), { value: [443, 8443] });
  assert.equal(parsedDraft(ports, "443, 8443, 9443"), null);
  assert.equal(parsedDraft(ports, ""), null);
  assert.equal(parsedDraft(ports, "70000"), null);
});
