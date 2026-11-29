import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render, seedMe } from "../infra/testing.tsx";

const { DestinationsSection } = await import("./backups.destinations.tsx");
const { destinationsQuery, summaryQuery } = await import("./backups.queries.ts");

function destination(id: string, name: string, isInUse: boolean) {
  return {
    id,
    name,
    provider: "s3",
    config: { region: "auto", bucket: name },
    endpoint: "https://s3.example.test",
    isInUse,
    lastTest: null,
  };
}

function seed(client: QueryClient) {
  seedMe(client, "owner");
  client.setQueryData(
    destinationsQuery.queryKey,
    infinite([
      destination("sd_1", "chosen", false),
      destination("sd_2", "holder", true),
      destination("sd_3", "idle", false),
    ]) as never,
  );
  client.setQueryData(summaryQuery.queryKey, { destinationIds: ["sd_1"] } as never);
}

test("Delete is disabled for a chosen destination and one that holds copies, and offered for an idle one", () => {
  const html = render(DestinationsSection, { seed });
  const button = (name: string) => html.match(new RegExp(`<button[^>]*aria-label="Delete ${name}"[^>]*>`))?.[0] ?? "";
  assert.match(button("chosen"), / disabled=""/);
  assert.match(button("holder"), / disabled=""/);
  assert.doesNotMatch(button("idle"), / disabled=""/);
  assert.notEqual(button("idle"), "");
});
