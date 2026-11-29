import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { render, seedMe } from "../infra/testing.tsx";

const { Page } = await import("./license.page.tsx");
const { marquekeyLicenseQuery } = await import("./license.queries.ts");
const { capabilitiesQuery } = await import("../capabilities/capabilities.queries.ts");

const UPGRADE = "https://marquekey.com/pricing";

function seed(license: Record<string, unknown>, items: Record<string, unknown>[] = []) {
  return (client: QueryClient) => {
    seedMe(client);
    client.setQueryData(marquekeyLicenseQuery.queryKey, {
      reason: null,
      serverStatus: null,
      license: null,
      upgradeUrl: UPGRADE,
      ...license,
    } as never);
    client.setQueryData(capabilitiesQuery.queryKey, { state: license.state, upgradeUrl: UPGRADE, items } as never);
  };
}

const DOCUMENT = {
  id: "lic_01JB7R1N8C",
  plan: "plan_1",
  customer: "cus_1",
  issuedAt: "2026-01-01T00:00:00Z",
  expiresAt: "2027-01-01T00:00:00Z",
  graceUntil: "2027-01-15T00:00:00Z",
  features: ["auth.sso"],
  limits: { resellers: 2 },
};

test("a POC build says every capability is on and asks for no license", () => {
  const html = render(Page, { seed: seed({ state: "poc" }) });
  assert.match(html, /Every capability is on while this build has no license key/);
  assert.doesNotMatch(html, /Activate a license/);
  assert.doesNotMatch(html, /Activate without network/);
});

test("without a license the operator sees Community, the activation by key and by file, and Contact sales", () => {
  const html = render(Page, {
    seed: seed({ state: "unlicensed" }, [
      {
        capability: "auth.sso",
        tier: "enterprise",
        scope: "vendor",
        status: "locked",
        limitKey: "sso.users",
        limit: null,
      },
    ]),
  });
  assert.match(html, /Community edition/);
  assert.match(html, /Activate a license/);
  assert.match(html, /Activate without network/);
  assert.match(html, /SSO and SCIM/);
  assert.match(html, /href="https:\/\/marquekey.com\/#contact-sales"/);
  assert.doesNotMatch(html, /Refresh now/);
});

test("a valid license shows its dates, Refresh now and its capabilities with their limits", () => {
  const html = render(Page, {
    seed: seed({ state: "valid", license: DOCUMENT }, [
      {
        capability: "resellers.issuers",
        tier: "enterprise",
        scope: "vendor",
        status: "enabled",
        limitKey: "resellers",
        limit: 2,
      },
      {
        capability: "auth.sso",
        tier: "enterprise",
        scope: "vendor",
        status: "enabled",
        limitKey: "sso.users",
        limit: null,
      },
    ]),
  });
  assert.match(html, /Enterprise until/);
  assert.match(html, /lic_01JB7R1N8C/);
  assert.match(html, /Refresh now/);
  assert.match(html, /up to 2/);
  assert.match(html, /no limit/);
  assert.doesNotMatch(html, /Activate a license/);
});

test("an expired license says why and offers the activation again", () => {
  const html = render(Page, { seed: seed({ state: "expired", reason: "revoked_issuer", license: DOCUMENT }) });
  assert.match(html, /The issuer of this license was revoked/);
  assert.match(html, /Activate a license/);
});
