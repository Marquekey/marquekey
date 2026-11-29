import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { type GuardState, licenseIn, STATES, UPGRADE_URL } from "../guard-states.ts";
import { brandingOf, LICENSE_KEY } from "../testing/fixtures.ts";
import { useSdkHarness } from "../testing/harness.ts";
import type { GuardOptions } from "./index.ts";
import { licenseState, requireFeature, requireLimit } from "./index.ts";

const sdk = useSdkHarness();

async function appIn(state: GuardState, guard: Partial<Omit<GuardOptions, "license">> = {}, texts = {}) {
  sdk.server.branding = brandingOf(texts);
  const license = await licenseIn(sdk, state, { upgradeUrl: UPGRADE_URL });
  const options = { license, ...guard };
  const app = new Hono();
  app.get("/sso", requireFeature("sso", options), (c) => c.text("sso"));
  app.get("/reports", requireFeature("reports", options), (c) => c.text("reports"));
  app.post(
    "/seats/:used",
    requireLimit("seats", (c) => Number(c.req.param("used")), options),
    (c) => c.text("created"),
  );
  app.post(
    "/servers",
    requireLimit("servers", () => 1_000_000, options),
    (c) => c.text("created"),
  );
  app.get("/license", licenseState({ license }));
  return app;
}

const EXPECTED: Record<GuardState, { status: number; grace: boolean }> = {
  valid: { status: 200, grace: false },
  grace: { status: 200, grace: true },
  paused: { status: 200, grace: false },
  expired: { status: 402, grace: false },
  unlicensed: { status: 402, grace: false },
};

describe("requireFeature for Hono in each state (02 5.15)", () => {
  for (const state of STATES) {
    test(`${state}: a licensed feature answers ${EXPECTED[state].status}`, async () => {
      const response = await (await appIn(state)).request("/sso");
      expect(response.status).toBe(EXPECTED[state].status);
      expect(response.headers.get("Marquekey-License-State")).toBe(EXPECTED[state].grace ? "grace" : null);
      if (response.status === 200) {
        expect(await response.text()).toBe("sso");
      }
    });
  }

  test("a feature the license does not include is 402 with the upgrade url and the vendor message", async () => {
    const response = await (await appIn("valid")).request("/reports");
    expect(response.status).toBe(402);
    expect(await response.json()).toEqual({
      code: "feature_not_licensed",
      feature: "reports",
      upgradeUrl: UPGRADE_URL,
      message: `reports is not included in your Acme plan. Upgrade at ${UPGRADE_URL}.`,
    });
  });

  test("the status is configurable to 403 and the locale picks the catalog", async () => {
    const response = await (await appIn("valid", { status: 403, locale: "es" })).request("/reports");
    expect(response.status).toBe(403);
    const body = (await response.json()) as { message: string };
    expect(body.message).toContain("Acme");
    expect(body.message).not.toContain("is not included");
  });

  test("the vendor text of the branding overrides the catalog", async () => {
    const app = await appIn("valid", {}, { "sdk.featureNotLicensed": "{feature} needs a higher {vendorName} plan" });
    const body = (await (await app.request("/reports")).json()) as { message: string };
    expect(body.message).toBe("reports needs a higher Acme plan");
  });

  test("a license source function is read on every request", async () => {
    const license = await licenseIn(sdk, "valid");
    let current = license;
    const app = new Hono();
    app.get("/sso", requireFeature("sso", { license: () => current }), (c) => c.text("sso"));
    expect((await app.request("/sso")).status).toBe(200);
    current = await sdk.load();
    expect((await app.request("/sso")).status).toBe(402);
  });
});

describe("requireLimit for Hono creates (02 5.15)", () => {
  test("below the limit passes, at the limit is 402 limit_reached", async () => {
    const app = await appIn("valid");
    expect((await app.request("/seats/24", { method: "POST" })).status).toBe(200);
    const response = await app.request("/seats/25", { method: "POST" });
    expect(response.status).toBe(402);
    expect(await response.json()).toEqual({
      code: "limit_reached",
      limit: "seats",
      max: 25,
      current: 25,
      upgradeUrl: UPGRADE_URL,
      message: `You reached the limit of seats (25). Upgrade at ${UPGRADE_URL}.`,
    });
  });

  test("an absent limit is unlimited", async () => {
    expect((await (await appIn("valid")).request("/servers", { method: "POST" })).status).toBe(200);
  });

  for (const state of STATES) {
    test(`${state}: a create below the limit`, async () => {
      const response = await (await appIn(state)).request("/seats/1", { method: "POST" });
      expect(response.status).toBe(state === "expired" || state === "unlicensed" ? 402 : 200);
      expect(response.headers.get("Marquekey-License-State")).toBe(state === "grace" ? "grace" : null);
    });
  }

  test("403 is configurable", async () => {
    const response = await (await appIn("valid", { status: 403 })).request("/seats/99", { method: "POST" });
    expect(response.status).toBe(403);
  });
});

describe("licenseState for Hono never exposes secrets (02 5.15)", () => {
  test("valid answers the public state with exactly these fields", async () => {
    const response = await (await appIn("valid")).request("/license");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "features", "graceUntil", "limits", "state", "upgradeUrls"]);
    expect(body).toMatchObject({
      state: "valid",
      features: ["sso", "audit"],
      limits: { seats: 25 },
      upgradeUrls: { default: UPGRADE_URL },
    });
  });

  for (const state of STATES) {
    test(`${state}: the body has no bundle, key, jkt or customer`, async () => {
      sdk.server.branding = brandingOf();
      const license = await licenseIn(sdk, state);
      const app = new Hono();
      app.get("/license", licenseState({ license }));
      const text = await (await app.request("/license")).text();
      const body = JSON.parse(text) as Record<string, unknown>;
      expect(body.state).toBe(state);
      for (const secret of [LICENSE_KEY, license.instance.id, "cus_", "lic_", "plan_", "iss_", "cnf", "jkt", "eyJ"]) {
        expect(text).not.toContain(secret);
      }
      if (state === "expired" || state === "unlicensed") {
        expect([body.features, body.limits]).toEqual([[], {}]);
      }
    });
  }
});
