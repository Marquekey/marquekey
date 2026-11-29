import { expect, test } from "bun:test";
import { brandedMessage, SDK_MESSAGE_LOCALES, sdkMessage } from "./index.ts";

test("messages fill their parameters and keep the ones that were not given", () => {
  expect(sdkMessage("license_expired", "es", { date: "2027-01-01", renewUrl: "https://x.test" })).toBe(
    "Tu licencia venció el 2027-01-01. Renuévala en https://x.test.",
  );
  expect(sdkMessage("license_expired", "en", { date: "2027-01-01" })).toContain("{renewUrl}");
});

test("the locale resolves by language and falls back to English", () => {
  const params = { retryAfter: "10:00" };
  expect(sdkMessage("takeover_rate_limited", "pt", params)).toContain("Muitas transferências");
  expect(sdkMessage("takeover_rate_limited", "pt_br", params)).toContain("Muitas transferências");
  expect(sdkMessage("takeover_rate_limited", "es-MX", params)).toContain("Demasiados");
  expect(sdkMessage("takeover_rate_limited", "fr", params)).toContain("Too many");
  expect(sdkMessage("takeover_rate_limited", undefined, params)).toContain("Too many");
});

test("the propagated license rejections reuse the server status messages", () => {
  const params = { vendorName: "Acme", supportUrl: "https://acme.test/help" };
  for (const status of ["suspended", "ended", "revoked"]) {
    expect(sdkMessage(`license_${status}`, "en", params)).toBe(sdkMessage(`server_status.${status}`, "en", params));
  }
  expect(sdkMessage("license_suspended", "es", params)).toContain("Acme suspendió");
});

test("a code without an end-user message has none", () => {
  expect(sdkMessage("mode_mismatch", "en")).toBeUndefined();
  expect(sdkMessage("trial_pending", "en")).toBeUndefined();
});

test("a vendor text wins over the built-in message and an empty one falls back to it", () => {
  const params = { date: "2027-01-01", renewUrl: "https://x.test" };
  const texts = { "sdk.expired": "Pay up before {date}: {renewUrl}", "sdk.grace": "", "sdk.unlicensed": "  " };
  expect(brandedMessage("sdk.expired", { texts, locale: "es", params })).toBe(
    "Pay up before 2027-01-01: https://x.test",
  );
  expect(brandedMessage("sdk.expired", { texts: {}, locale: "es", params })).toBe(
    sdkMessage("license_expired", "es", params),
  );
  expect(brandedMessage("sdk.grace", { texts, params: { ...params, graceUntil: "2027-02-01" } })).toContain(
    "keeps working until 2027-02-01",
  );
  expect(brandedMessage("sdk.unlicensed", { texts, locale: "pt-BR" })).toContain("Esta cópia não tem licença");
  expect(brandedMessage("sdk.unknown", { texts })).toBeUndefined();
});

test("no built-in branded message names the platform", () => {
  for (const locale of SDK_MESSAGE_LOCALES) {
    for (const key of [
      "sdk.expired",
      "sdk.grace",
      "sdk.featureNotLicensed",
      "sdk.instanceLimitReached",
      "sdk.unlicensed",
    ]) {
      expect(brandedMessage(key, { locale })).not.toMatch(/marquekey/i);
    }
  }
});
