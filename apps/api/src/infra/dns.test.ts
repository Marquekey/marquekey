import assert from "node:assert/strict";
import { test } from "node:test";
import { startTestDns } from "./dns.test-server.ts";
import { type DnsLimits, verifyDomainTxt } from "./dns.ts";

const LIMITS: DnsLimits = { queryTimeoutMs: 300, deadlineMs: 15_000, maxQueries: 150, maxReferrals: 10, maxDepth: 3 };

const dns = await startTestDns();
const WIDE_NAMESERVERS = Array.from({ length: 80 }, (_, index) => `ns${index}.hosts.alt`);
await dns.serve("11.0.1.1", {
  "": [
    { name: "test", type: "NS", data: "ns.nic.test" },
    { name: "ns.nic.test", type: "A", data: "11.0.1.2" },
    { name: "alt", type: "NS", data: "ns-lame.alt" },
    { name: "alt", type: "NS", data: "ns-good.alt" },
    { name: "ns-lame.alt", type: "A", data: "11.0.1.6" },
    { name: "ns-good.alt", type: "A", data: "11.0.1.7" },
  ],
});
await dns.serve("11.0.1.2", {
  test: [
    { name: "cycle.test", type: "NS", data: "ns.cycle.test" },
    { name: "hijack.test", type: "NS", data: "ns.attacker.example" },
    { name: "ns.attacker.example", type: "A", data: "11.0.1.66" },
    { name: "tld.test", type: "NS", data: "ns1.tld.test" },
    { name: "tld.test", type: "NS", data: "NS1.tld.test." },
    { name: "ns1.tld.test", type: "A", data: "11.0.1.3" },
    { name: "nonaa.test", type: "NS", data: "ns1.nonaa.test" },
    { name: "ns1.nonaa.test", type: "A", data: "11.0.1.8" },
    ...WIDE_NAMESERVERS.map((ns) => ({ name: "wide.test", type: "NS" as const, data: ns })),
  ],
});
await dns.serve("11.0.1.3", {
  "tld.test": [
    { name: "tld.test", type: "NS", data: "ns1.tld.test" },
    { name: "ns1.tld.test", type: "A", data: "11.0.1.3" },
    { name: "_domain-verify.tld.test", type: "TXT", data: "expected-token" },
    { name: "_domain-verify.www.tld.test", type: "TXT", data: "www-token" },
    { name: "api.tld.test", type: "A", data: "11.0.1.80" },
  ],
});
await dns.serve("11.0.1.8", {
  "nonaa.test": [{ name: "_domain-verify.nonaa.test", type: "TXT", data: "expected-token" }],
});
await dns.serve("11.0.1.6", { alt: [] });
await dns.serve("11.0.1.7", {
  alt: WIDE_NAMESERVERS.map((ns, index) => ({ name: ns, type: "A" as const, data: `11.0.2.${index}` })),
  "ok.alt": [
    { name: "ok.alt", type: "NS", data: "ns.ok.alt" },
    { name: "ns.ok.alt", type: "A", data: "11.0.1.7" },
    { name: "_domain-verify.ok.alt", type: "TXT", data: "alt-token" },
  ],
});
dns.server("11.0.1.8").mode = "non-authoritative";
dns.server("11.0.1.6").mode = "lame";
await dns.serve("11.0.1.66", { "hijack.test": [{ name: "_domain-verify.hijack.test", type: "TXT", data: "x" }] });
dns.network.roots = ["11.0.1.1"];

test("a zone is verified by walking the delegation from the root to its nameservers, each one once", async () => {
  const check = await verifyDomainTxt(dns.network, "tld.test", "_domain-verify.tld.test", "expected-token", LIMITS);
  assert.deepEqual(check, {
    verified: true,
    reason: null,
    zone: "tld.test",
    scope: "zone",
    nameservers: [{ name: "ns1.tld.test", address: "11.0.1.3", found: true, error: null }],
  });
  const other = await verifyDomainTxt(dns.network, "tld.test", "_domain-verify.tld.test", "another-token", LIMITS);
  assert.equal(other.reason, "txt_missing");
});

test("a name that is not a zone cut is checked as a host in the zone that contains it, and only that host", async () => {
  const host = await verifyDomainTxt(dns.network, "www.tld.test", "_domain-verify.www.tld.test", "www-token", LIMITS);
  assert.deepEqual(host, {
    verified: true,
    reason: null,
    zone: "tld.test",
    scope: "host",
    nameservers: [{ name: "ns1.tld.test", address: "11.0.1.3", found: true, error: null }],
  });
  const sibling = await verifyDomainTxt(
    dns.network,
    "api.tld.test",
    "_domain-verify.api.tld.test",
    "www-token",
    LIMITS,
  );
  assert.deepEqual(
    [sibling.verified, sibling.reason, sibling.zone, sibling.scope],
    [false, "txt_missing", "tld.test", "host"],
  );
  const missing = await verifyDomainTxt(
    dns.network,
    "nothing.tld.test",
    "_domain-verify.nothing.tld.test",
    "www-token",
    LIMITS,
  );
  assert.equal(missing.reason, "nxdomain");
});

test("glue for a nameserver outside the zone of the server that sends it is ignored", async () => {
  const check = await verifyDomainTxt(dns.network, "hijack.test", "_domain-verify.hijack.test", "x", LIMITS);
  assert.equal(check.verified, false);
  assert.equal(check.reason, "nameserver_unresolved");
  assert.equal(dns.server("11.0.1.66").queries, 0);
});

test("a nameserver that can only be found through itself ends the check instead of looping", async () => {
  const check = await verifyDomainTxt(dns.network, "cycle.test", "_domain-verify.cycle.test", "x", LIMITS);
  assert.equal(check.verified, false);
  assert.equal(check.reason, "nameserver_unresolved");
});

test("without an answering root the check fails as unreachable", async () => {
  const check = await verifyDomainTxt(
    { ...dns.network, roots: [] },
    "tld.test",
    "_domain-verify.tld.test",
    "x",
    LIMITS,
  );
  assert.equal(check.reason, "unreachable");
});

test("a TXT answer without the authoritative flag does not verify", async () => {
  const check = await verifyDomainTxt(dns.network, "nonaa.test", "_domain-verify.nonaa.test", "expected-token", LIMITS);
  assert.equal(check.verified, false);
  assert.equal(check.reason, "not_authoritative");
});

test("a forged answer with another id, to another question or of another type is discarded", async () => {
  const server = dns.server("11.0.1.3");
  try {
    for (const kind of ["wrong-id", "wrong-question", "wrong-type"] as const) {
      server.forgery = { kind, txt: "forged-token" };
      const check = await verifyDomainTxt(dns.network, "tld.test", "_domain-verify.tld.test", "forged-token", LIMITS);
      assert.equal(check.verified, false, kind);
      assert.equal(check.reason, "txt_missing", kind);
    }
  } finally {
    server.forgery = null;
  }
});

test("a truncated answer counts as no answer", async () => {
  const server = dns.server("11.0.1.3");
  server.mode = "truncated";
  try {
    const check = await verifyDomainTxt(dns.network, "tld.test", "_domain-verify.tld.test", "expected-token", LIMITS);
    assert.equal(check.verified, false);
    assert.equal(check.reason, "unreachable");
  } finally {
    server.mode = "normal";
  }
});

test("a lame server in the delegation is skipped and the next one answers", async () => {
  const before = dns.server("11.0.1.6").queries;
  const check = await verifyDomainTxt(dns.network, "ok.alt", "_domain-verify.ok.alt", "alt-token", LIMITS);
  assert.equal(check.verified, true, JSON.stringify(check));
  assert.ok(dns.server("11.0.1.6").queries > before);
});

test("a check stops at 150 queries", async () => {
  const sent = () =>
    ["11.0.1.1", "11.0.1.2", "11.0.1.6", "11.0.1.7"].reduce((total, address) => total + dns.server(address).queries, 0);
  const before = sent();
  const check = await verifyDomainTxt(dns.network, "wide.test", "_domain-verify.wide.test", "x", LIMITS);
  assert.equal(check.reason, "dns_error");
  assert.ok(sent() - before <= 150, `${sent() - before} queries`);
  assert.ok(sent() - before >= 140, `${sent() - before} queries`);
});
