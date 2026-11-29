import { expect, test } from "bun:test";
import { EVENT_TYPE_PATTERN, webhookEnvelopeSchema } from "./webhook.ts";

const ULID = "01JB0000000000000000000000";
const envelope = {
  id: `evt_${ULID}`,
  type: "license.created",
  createdAt: "2026-10-28T10:00:00Z",
  mode: "test",
  productId: `prod_${ULID}`,
  data: { licenseId: `lic_${ULID}` },
  apiVersion: "2026-10-21",
};

test("a complete envelope parses and the product is optional", () => {
  expect(webhookEnvelopeSchema.safeParse(envelope).success).toBe(true);
  const { productId: _, ...withoutProduct } = envelope;
  expect(webhookEnvelopeSchema.safeParse(withoutProduct).success).toBe(true);
});

test("another api version, a bad event id or a bad type is rejected", () => {
  expect(webhookEnvelopeSchema.safeParse({ ...envelope, apiVersion: "2027-01-01" }).success).toBe(false);
  expect(webhookEnvelopeSchema.safeParse({ ...envelope, id: "lic_x" }).success).toBe(false);
  expect(webhookEnvelopeSchema.safeParse({ ...envelope, type: "License" }).success).toBe(false);
});

test("event types with underscores in either part are accepted", () => {
  for (const type of ["api_key.created", "test_data.deleted", "activation_link.created"]) {
    expect(EVENT_TYPE_PATTERN.test(type)).toBe(true);
    expect(webhookEnvelopeSchema.safeParse({ ...envelope, type }).success).toBe(true);
  }
});
