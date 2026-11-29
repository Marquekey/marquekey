import { expect, test } from "bun:test";
import { fixtureId, seededRandom } from "@marquekey/db/testing/fixtures";
import { startTestDns } from "../infra/dns.test-server.ts";
import { type TestPrincipal, useHarness } from "../infra/testing.ts";

const random = seededRandom("domains");
const harness = useHarness("domains");
const dns = await startTestDns();
dns.network.roots = ["11.0.3.1"];
await dns.serve("11.0.3.1", {
  "": [
    { name: "test", type: "NS", data: "ns.nic.test" },
    { name: "ns.nic.test", type: "A", data: "11.0.3.2" },
  ],
});
await dns.serve("11.0.3.2", {
  test: [
    { name: "acme.test", type: "NS", data: "ns1.acme.test" },
    { name: "ns1.acme.test", type: "A", data: "11.0.3.3" },
  ],
});
await dns.serve("11.0.3.3", {
  "acme.test": [
    { name: "acme.test", type: "NS", data: "ns1.acme.test" },
    { name: "ns1.acme.test", type: "A", data: "11.0.3.3" },
  ],
});

const admin: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null, role: "admin" };

interface DomainView {
  id: string;
  status: string;
  verificationRecord: { name: string; value: string };
}

test("a domain is verified once its TXT record is published at every nameserver of the zone", async () => {
  harness.deps.dns = dns.network;
  const created = await harness.request(admin, "POST", "/v1/domains", { hostname: "Acme.TEST." });
  expect(created.status).toBe(201);
  const domain = created.json as DomainView;
  expect(domain).toMatchObject({ status: "pending", verificationRecord: { name: "_marquekey-verify.acme.test" } });
  const pending = await harness.request(admin, "POST", `/v1/domains/${domain.id}/check`);
  expect(pending.json).toMatchObject({ domain: { status: "pending" }, check: { verified: false } });
  dns
    .records("11.0.3.3", "acme.test")
    .push({ name: "_marquekey-verify.acme.test", type: "TXT", data: domain.verificationRecord.value });
  const verified = await harness.request(admin, "POST", `/v1/domains/${domain.id}/check`);
  expect(verified.json).toMatchObject({ domain: { status: "verified" }, check: { verified: true } });
  const duplicate = await harness.request(admin, "POST", "/v1/domains", { hostname: "acme.test" });
  expect(duplicate.json).toMatchObject({ code: "domain_exists" });
  expect((await harness.request(admin, "DELETE", `/v1/domains/${domain.id}`)).status).toBe(200);
  expect((await harness.request(admin, "GET", "/v1/domains")).json).toEqual({ data: [], nextCursor: null });
});

test("the address of the instance and a hostname that is not a domain are rejected", async () => {
  expect((await harness.request(admin, "POST", "/v1/domains", { hostname: "localhost" })).status).toBe(400);
  expect((await harness.request(admin, "POST", "/v1/domains", { hostname: "http://x.test/" })).status).toBe(400);
});

test("the list of domains comes by hostname in bounded pages that a cursor continues", async () => {
  const owner: TestPrincipal = { vendorId: fixtureId(random, "ven_"), mode: "test", resellerId: null };
  for (const hostname of ["one.example", "two.example", "three.example"]) {
    expect((await harness.request(owner, "POST", "/v1/domains", { hostname })).status).toBe(201);
    harness.clock.advance(1_000);
  }
  const first = await harness.request(owner, "GET", "/v1/domains?limit=2");
  const firstPage = first.json as { data: { hostname: string }[]; nextCursor: string };
  expect(firstPage.data.map((item) => item.hostname)).toEqual(["one.example", "three.example"]);
  const second = await harness.request(owner, "GET", `/v1/domains?limit=2&cursor=${firstPage.nextCursor}`);
  expect(second.json).toMatchObject({ data: [{ hostname: "two.example" }], nextCursor: null });
  expect((await harness.request(owner, "GET", "/v1/domains?limit=201")).json).toMatchObject({
    code: "invalid_request",
  });
  expect((await harness.request(owner, "GET", "/v1/domains?cursor=usr_1")).json).toMatchObject({
    code: "invalid_cursor",
  });
});
