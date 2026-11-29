import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { paypalReady, sponsorLinks } from "../sponsor/sponsor.data.ts";
import { siteConfig } from "./site.config.ts";

test("the install command and the docs follow the domain table", () => {
  expect(siteConfig.installCommand).toBe("curl -fsSL https://get.marquekey.com | sh");
  for (const url of [siteConfig.docsUrl, siteConfig.quickstartUrl, siteConfig.formatSpecUrl]) {
    expect(new URL(url).host).toBe("docs.marquekey.com");
  }
});

test("the placeholder PayPal button is never shown", () => {
  if (sponsorLinks.paypal.includes("hosted_button_id=MARQUEKEY")) {
    expect(paypalReady).toBe(false);
  }
});

test("the production build has no lab pages", () => {
  expect(existsSync(new URL("../pages/lab", import.meta.url))).toBe(false);
});
