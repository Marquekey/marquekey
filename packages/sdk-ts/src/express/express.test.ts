import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { type GuardState, licenseIn, STATES, UPGRADE_URL } from "../guard-states.ts";
import { brandingOf, LICENSE_KEY } from "../testing/fixtures.ts";
import { useSdkHarness } from "../testing/harness.ts";
import type { GuardOptions } from "./index.ts";
import { licenseState, requireFeature, requireLimit } from "./index.ts";

const sdk = useSdkHarness();
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function listen(app: express.Express) {
  const server = await new Promise<Server>((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started));
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (path: string, method = "GET") => fetch(base + path, { method });
}

async function appIn(state: GuardState, guard: Partial<Omit<GuardOptions, "license">> = {}, texts = {}) {
  sdk.server.branding = brandingOf(texts);
  const license = await licenseIn(sdk, state, { upgradeUrl: UPGRADE_URL });
  const options = { license, ...guard };
  const app = express();
  app.get("/sso", requireFeature("sso", options), (_req, res) => void res.send("sso"));
  app.get("/reports", requireFeature("reports", options), (_req, res) => void res.send("reports"));
  app.post(
    "/seats/:used",
    requireLimit("seats", (req) => Number(req.params.used), options),
    (_req, res) => void res.send("created"),
  );
  app.post(
    "/servers",
    requireLimit("servers", () => 1_000_000, options),
    (_req, res) => void res.send("created"),
  );
  app.get("/license", licenseState({ license }));
  return listen(app);
}

const EXPECTED: Record<GuardState, { status: number; grace: boolean }> = {
  valid: { status: 200, grace: false },
  grace: { status: 200, grace: true },
  paused: { status: 200, grace: false },
  expired: { status: 402, grace: false },
  unlicensed: { status: 402, grace: false },
};

describe("requireFeature for Express in each state (02 5.15)", () => {
  for (const state of STATES) {
    test(`${state}: a licensed feature answers ${EXPECTED[state].status}`, async () => {
      const response = await (await appIn(state))("/sso");
      expect(response.status).toBe(EXPECTED[state].status);
      expect(response.headers.get("Marquekey-License-State")).toBe(EXPECTED[state].grace ? "grace" : null);
      if (response.status === 200) {
        expect(await response.text()).toBe("sso");
      }
    });
  }

  test("a feature the license does not include is 402 with the upgrade url and the vendor message", async () => {
    const response = await (await appIn("valid"))("/reports");
    expect(response.status).toBe(402);
    expect(await response.json()).toEqual({
      code: "feature_not_licensed",
      feature: "reports",
      upgradeUrl: UPGRADE_URL,
      message: `reports is not included in your Acme plan. Upgrade at ${UPGRADE_URL}.`,
    });
  });

  test("the status is configurable to 403", async () => {
    expect((await (await appIn("valid", { status: 403 }))("/reports")).status).toBe(403);
  });

  test("the vendor text of the branding overrides the catalog", async () => {
    const request = await appIn(
      "valid",
      {},
      { "sdk.featureNotLicensed": "{feature} needs a higher {vendorName} plan" },
    );
    const body = (await (await request("/reports")).json()) as { message: string };
    expect(body.message).toBe("reports needs a higher Acme plan");
  });

  test("an error thrown by the license source reaches the error handler", async () => {
    const app = express();
    app.get(
      "/sso",
      requireFeature("sso", {
        license: () => {
          throw new Error("boom");
        },
      }),
      (_req, res) => void res.send("sso"),
    );
    app.use((_error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).send("handled");
    });
    const response = await (await listen(app))("/sso");
    expect([response.status, await response.text()]).toEqual([500, "handled"]);
  });
});

describe("requireLimit for Express creates (02 5.15)", () => {
  test("below the limit passes, at the limit is 402 limit_reached", async () => {
    const request = await appIn("valid");
    expect((await request("/seats/24", "POST")).status).toBe(200);
    const response = await request("/seats/25", "POST");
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
    expect((await (await appIn("valid"))("/servers", "POST")).status).toBe(200);
  });

  for (const state of STATES) {
    test(`${state}: a create below the limit`, async () => {
      const response = await (await appIn(state))("/seats/1", "POST");
      expect(response.status).toBe(state === "expired" || state === "unlicensed" ? 402 : 200);
      expect(response.headers.get("Marquekey-License-State")).toBe(state === "grace" ? "grace" : null);
    });
  }

  test("403 is configurable", async () => {
    expect((await (await appIn("valid", { status: 403 }))("/seats/99", "POST")).status).toBe(403);
  });
});

describe("licenseState for Express never exposes secrets (02 5.15)", () => {
  test("valid answers the public state with exactly these fields", async () => {
    const response = await (await appIn("valid"))("/license");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "features", "graceUntil", "limits", "state", "upgradeUrls"]);
    expect(body).toMatchObject({ state: "valid", features: ["sso", "audit"], limits: { seats: 25 } });
  });

  for (const state of STATES) {
    test(`${state}: the body has no bundle, key, jkt or customer`, async () => {
      sdk.server.branding = brandingOf();
      const license = await licenseIn(sdk, state);
      const app = express();
      app.get("/license", licenseState({ license }));
      const text = await (await (await listen(app))("/license")).text();
      expect((JSON.parse(text) as { state: string }).state).toBe(state);
      for (const secret of [LICENSE_KEY, license.instance.id, "cus_", "lic_", "iss_", "cnf", "jkt", "eyJ"]) {
        expect(text).not.toContain(secret);
      }
    });
  }
});
