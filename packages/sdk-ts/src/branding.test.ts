import { describe, expect, test } from "bun:test";
import { brandedMessage } from "./messages/index.ts";
import { memoryStorage } from "./storage.ts";
import { brandingOf, DAY, linksOf, PRODUCT } from "./testing/fixtures.ts";
import { useSdkHarness } from "./testing/harness.ts";

const sdk = useSdkHarness();

describe("the branding is stored next to the bundle and refreshed with the check-ins (03 5.9.5)", () => {
  test("activation stores it and a restart shows it without the network", async () => {
    sdk.server.branding = brandingOf({ "sdk.expired": "Renew {renewUrl} now" });
    const storage = memoryStorage();
    const license = await sdk.activated(storage);
    expect(license.branding?.name).toBe("Acme");
    expect(sdk.server.brandingRequests[0]).toBe(`/v1/public/products/${PRODUCT}/branding?mode=test`);
    expect(await sdk.saved(storage)).toHaveProperty("branding");
    license.close();
    await sdk.server.close();
    const offline = await sdk.load({ storage, server: "http://127.0.0.1:9", timeoutMs: 200 });
    expect(offline.branding?.texts["sdk.expired"]).toBe("Renew {renewUrl} now");
    expect(
      brandedMessage("sdk.expired", { texts: offline.branding?.texts, params: { renewUrl: "https://r.test" } }),
    ).toBe("Renew https://r.test now");
  });

  test("two reads of the branding return the same parsed object", async () => {
    sdk.server.branding = brandingOf();
    const license = await sdk.activated(memoryStorage());
    expect(license.branding).not.toBeNull();
    expect(license.branding).toBe(license.branding);
  });

  test("a refresh picks up a changed text and the locale option is sent", async () => {
    sdk.server.branding = brandingOf();
    const storage = memoryStorage();
    const license = await sdk.activated(storage, { locale: "es" });
    expect(sdk.server.brandingRequests[0]).toContain("locale=es");
    expect(license.branding?.texts["sdk.grace"]).toBe("");
    sdk.server.branding = brandingOf({ "sdk.grace": "Gracia" }, "Acme 2");
    sdk.advance(DAY);
    await license.refresh();
    expect([license.branding?.name, license.branding?.texts["sdk.grace"]]).toEqual(["Acme 2", "Gracia"]);
  });

  test("a failing or invalid branding never breaks the license and keeps the stored one", async () => {
    sdk.server.branding = brandingOf();
    const license = await sdk.activated();
    sdk.server.branding = { schema: "other" };
    sdk.advance(DAY);
    await license.refresh();
    expect(license.state).toBe("valid");
    expect(license.branding?.name).toBe("Acme");
    sdk.server.branding = null;
    sdk.advance(DAY);
    await license.refresh();
    expect(license.branding?.name).toBe("Acme");
  });

  test("it is fetched again only after the renewal interval and survives a deactivation", async () => {
    sdk.server.branding = brandingOf();
    const license = await sdk.activated();
    await license.refresh();
    expect(sdk.server.brandingRequests).toHaveLength(1);
    sdk.advance(DAY);
    await license.refresh();
    expect(sdk.server.brandingRequests).toHaveLength(2);
    await license.deactivate();
    expect(license.state).toBe("unlicensed");
    expect(license.branding?.name).toBe("Acme");
  });
});

describe("the upgrade link comes from the server before the configured one (01 5.12, 03 5.7.3)", () => {
  test("a feature with its own link uses it, any other goes to Contact sales and the config is the last resort", async () => {
    sdk.server.branding = brandingOf();
    sdk.server.links = linksOf({
      salesContactUrl: "https://store.acme.test/prod/contact",
      upgradeUrls: { reports: "https://store.acme.test/prod/buy?feature=reports" },
    });
    const license = await sdk.activated(memoryStorage(), { upgradeUrl: "https://acme.test/pricing" });
    expect(sdk.server.linksRequests[0]).toBe(`/v1/public/links?product=${PRODUCT}&mode=test`);
    expect(license.upgradeUrl("reports")).toBe("https://store.acme.test/prod/buy?feature=reports");
    expect(license.upgradeUrl("scim")).toBe("https://store.acme.test/prod/contact");
    expect(license.upgradeUrl()).toBe("https://store.acme.test/prod/buy");
    expect(() => license.require("scim")).toThrow(
      expect.objectContaining({ upgradeUrl: "https://store.acme.test/prod/contact" }),
    );
  });

  test("a feature named like an inherited property never reads the prototype", async () => {
    sdk.server.links = linksOf({
      salesContactUrl: "https://store.acme.test/prod/contact",
      upgradeUrls: { reports: "https://store.acme.test/prod/buy?feature=reports" },
    });
    const license = await sdk.activated(memoryStorage());
    expect(license.upgradeUrl("constructor")).toBe("https://store.acme.test/prod/contact");
    expect(license.upgradeUrl("toString")).toBe("https://store.acme.test/prod/contact");
    expect(sdk.server.linksRequests[0]).toBe(`/v1/public/links?product=${PRODUCT}&mode=test`);
  });

  test("with no links saved the branding contact link answers, as in the Go SDK", async () => {
    sdk.server.branding = {
      ...brandingOf(),
      links: { ...brandingOf().links, salesContactUrl: "https://store.acme.test/prod/contact" },
    };
    const license = await sdk.activated(memoryStorage(), { upgradeUrl: "https://acme.test/pricing" });
    expect(license.upgradeUrl("reports")).toBe("https://store.acme.test/prod/contact");
    expect(license.upgradeUrl()).toBe("https://store.acme.test/prod/contact");
  });

  test("without server links the configured link answers, and stored links survive a restart without network", async () => {
    const bare = await sdk.activated(memoryStorage(), { upgradeUrl: "https://acme.test/pricing" });
    expect(bare.upgradeUrl("reports")).toBe("https://acme.test/pricing");
    bare.close();
    sdk.server.links = linksOf({ upgradeUrls: { reports: "https://store.acme.test/prod/buy?feature=reports" } });
    const storage = memoryStorage();
    const license = await sdk.activated(storage, { upgradeUrl: "https://acme.test/pricing" });
    expect(license.upgradeUrl("reports")).toBe("https://store.acme.test/prod/buy?feature=reports");
    expect(license.upgradeUrl("scim")).toBe("https://acme.test/pricing");
    license.close();
    await sdk.server.close();
    const offline = await sdk.load({ storage, server: "http://127.0.0.1:9", timeoutMs: 200 });
    expect(offline.upgradeUrl("reports")).toBe("https://store.acme.test/prod/buy?feature=reports");
  });

  test("a failing or invalid links answer keeps the stored links", async () => {
    sdk.server.links = linksOf({ upgradeUrls: { reports: "https://store.acme.test/prod/buy?feature=reports" } });
    const license = await sdk.activated();
    sdk.server.links = { schema: "other" };
    sdk.advance(DAY);
    await license.refresh();
    expect(license.upgradeUrl("reports")).toBe("https://store.acme.test/prod/buy?feature=reports");
  });
});
