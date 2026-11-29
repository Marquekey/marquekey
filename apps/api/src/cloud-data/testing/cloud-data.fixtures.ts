import { expect } from "bun:test";
import { makeStripeConnection } from "@marquekey/db/testing/stripe.factory";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { fixtureContextOf } from "../../infra/testing/fixtures.ts";
import { discoverIsolationSeeds, type Harness, runIsolationSeeds, type TestPrincipal } from "../../infra/testing.ts";
import { runExportTick } from "../cloud-data.export.ts";

export async function keyPair() {
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

export async function seededVendor(harness: Harness): Promise<TestPrincipal> {
  const owner = harness.principal();
  await runIsolationSeeds(
    harness.sql,
    await discoverIsolationSeeds(),
    [
      { label: `${owner.vendorId}:test`, tenant: { vendorId: owner.vendorId, mode: "test" } },
      { label: `${owner.vendorId}:live`, tenant: { vendorId: owner.vendorId, mode: "live" } },
    ],
    harness.sealForFixtures,
  );
  return owner;
}

export async function exportOf(harness: Harness, owner: TestPrincipal, recipient: string) {
  const created = await harness.request(owner, "POST", "/v1/cloud/exports", { scope: "both", recipient });
  expect(created.status).toBe(201);
  const id = (created.json as { id: string }).id;
  await runExportTick(harness.deps);
  const listed = await harness.request(owner, "GET", "/v1/cloud/exports");
  expect((listed.json as { data: { id: string; status: string }[] }).data).toContainEqual(
    expect.objectContaining({ id, status: "ready" }),
  );
  const download = await harness.app.request(`http://localhost/v1/cloud/exports/${id}/download`, {
    headers: await harness.credentialHeaders(owner),
  });
  expect(download.status).toBe(200);
  return { id, bytes: new Uint8Array(await download.arrayBuffer()) };
}

export async function uploadExport(
  harness: Harness,
  owner: TestPrincipal,
  bytes: Uint8Array,
  key: Record<string, string>,
) {
  const form = new FormData();
  form.set("file", new File([new Uint8Array(bytes)], "export.tar.zst.age"));
  form.set("source", "marquekey");
  form.set("scope", "both");
  for (const [name, value] of Object.entries(key)) {
    form.set(name, value);
  }
  const response = await harness.app.request("http://localhost/v1/cloud/imports", {
    method: "POST",
    headers: await harness.credentialHeaders(owner),
    body: form,
  });
  return { status: response.status, json: (await response.json()) as Record<string, unknown> };
}

export async function withStripeConnections(harness: Harness, owner: TestPrincipal) {
  for (const mode of ["test", "live"] as const) {
    await makeStripeConnection(fixtureContextOf(harness, "cloud-data", { vendorId: owner.vendorId, mode }));
  }
}

export function blockerCodes(json: Record<string, unknown>): string[] {
  return ((json.report as { blockers?: { code: string }[] } | undefined)?.blockers ?? []).map((item) => item.code);
}
