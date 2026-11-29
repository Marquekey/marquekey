import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./brand-domains.page.tsx");
const { brandQuery } = await import("../brand/brand.queries.ts");
const { brandDomainsQuery } = await import("./brand-domains.queries.ts");

const brand = { id: "brd_1", name: "Acme" };

const domain = {
  id: "bdom_1",
  brandId: "brd_1",
  host: "store.acme.example",
  purpose: "store" as const,
  source: "dns" as const,
  status: "pending" as const,
  verificationRecord: { type: "TXT" as const, name: "_marquekey.store.acme.example", value: "marquekey-verify=abc" },
  routingRecord: { type: "CNAME" as const, name: "store.acme.example", value: "licenses.example.com" },
  lastCheckedAt: null,
  graceUntil: null,
  certificate: null,
};

function page(domains: unknown[], isCloud = false) {
  return render(Page, {
    seed: (client) => {
      seedMe(client);
      if (isCloud) {
        client.setQueryData(["auth-options"], {
          passkeysEnabled: false,
          socialProviders: [],
          credentialRules: { minLength: 12 },
          turnstileSiteKey: null,
          isCloud: true,
        });
      }
      client.setQueryData(brandQuery.queryKey, brand as never);
      client.setQueryData(brandDomainsQuery("brd_1").queryKey, domains as never);
    },
  });
}

test("a pending store domain shows its TXT and CNAME records, and the portal lives at /portal until it has its own", () => {
  const html = page([domain]);
  assert.match(html, /store\.acme\.example/);
  assert.match(html, /_marquekey\.store\.acme\.example/);
  assert.match(html, /marquekey-verify=abc/);
  assert.match(html, /licenses\.example\.com/);
  assert.match(html, /Waiting for the TXT record/);
  assert.match(html, /the portal is at \/portal on this domain/);
  assert.match(html, /Add domain/);
});

test("a failing domain says until when it keeps serving", () => {
  const html = page([
    { ...domain, status: "failing", graceUntil: "2026-11-09T00:00:00.000Z" },
    { ...domain, id: "bdom_2", purpose: "portal", host: "portal.acme.example", status: "verified" },
  ]);
  assert.match(html, /TXT record missing/);
  assert.match(html, /keeps serving until/);
  assert.doesNotMatch(html, /the portal is at \/portal/);
});

test("without a brand the page asks to create it first", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(brandQuery.queryKey, null);
    },
  });
  assert.match(html, /Create the brand first, then add its domains/);
});

test("in cloud a failed certificate shows its error and the text does not mention the installer", () => {
  const html = page(
    [
      {
        ...domain,
        status: "verified",
        certificate: { status: "failed", lastError: "dns_challenge_failed", retryAfter: null, notAfter: null },
      },
    ],
    true,
  );
  assert.match(html, /Certificate failed/);
  assert.match(html, /dns_challenge_failed/);
  assert.match(html, /Marquekey gets and renews the certificate/);
  assert.doesNotMatch(html, /Caddy/);
});

test("in cloud a pending certificate says when the next attempt is", () => {
  const html = page(
    [
      {
        ...domain,
        status: "verified",
        certificate: {
          status: "pending",
          lastError: "rate_limited",
          retryAfter: "2026-11-09T00:00:00.000Z",
          notAfter: null,
        },
      },
    ],
    true,
  );
  assert.match(html, /Issuing the certificate/);
  assert.match(html, /Next attempt/);
});

test("in cloud a failed certificate says it keeps being retried and when", () => {
  const html = page(
    [
      {
        ...domain,
        status: "verified",
        certificate: {
          status: "failed",
          lastError: "dns_challenge_failed",
          retryAfter: "2026-11-09T00:00:00.000Z",
          notAfter: null,
        },
      },
    ],
    true,
  );
  assert.match(html, /Next attempt/);
  assert.match(html, /keeps being retried/);
  assert.doesNotMatch(html, /not retried/);
});

test("in self-hosted the text still names the installer's Caddy", () => {
  assert.match(page([domain]), /Caddy/);
});
