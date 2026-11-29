import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PublicLicenseState } from "../guard.ts";
import { Gate, LicenseProvider, UpgradeButton, useLicense } from "./index.ts";

const UPGRADE = "https://acme.test/upgrade";

function licenseWith(overrides: Partial<PublicLicenseState> = {}): PublicLicenseState {
  return {
    state: "valid",
    features: ["sso"],
    limits: { seats: 5 },
    upgradeUrls: { default: UPGRADE },
    expiresAt: "2027-01-01T00:00:00.000Z",
    graceUntil: null,
    ...overrides,
  };
}

function render(initial: PublicLicenseState | undefined, ui: React.ReactNode, locale?: string): string {
  return renderToStaticMarkup(
    <LicenseProvider source="/api/license" initial={initial} locale={locale}>
      {ui}
    </LicenseProvider>,
  );
}

describe("Gate (02 5.15)", () => {
  test("renders the children when the feature is present", () => {
    const html = render(licenseWith(), <Gate feature="sso">SSO settings</Gate>);
    expect(html).toBe("SSO settings");
  });

  test("renders the default notice with the upgrade button when the feature is absent", () => {
    const html = render(licenseWith(), <Gate feature="audit">Audit log</Gate>);
    expect(html).not.toContain("Audit log");
    expect(html).toContain("audit is not included in your plan.");
    expect(html).toContain(`href="${UPGRADE}"`);
    expect(html).toContain(">Upgrade</a>");
  });

  test("renders a custom fallback instead of the notice", () => {
    const html = render(licenseWith(), <Gate feature="audit" fallback={<em>Locked</em>} />);
    expect(html).toBe("<em>Locked</em>");
  });

  test("keeps the children in grace", () => {
    const html = render(
      licenseWith({ state: "grace", graceUntil: "2027-01-08T00:00:00.000Z" }),
      <Gate feature="sso">SSO</Gate>,
    );
    expect(html).toBe("SSO");
  });

  test("locks everything when the license expired or is missing", () => {
    for (const state of ["expired", "unlicensed"] as const) {
      const html = render(licenseWith({ state, features: [], limits: {} }), <Gate feature="sso">SSO</Gate>);
      expect(html).not.toContain(">SSO<");
      expect(html).toContain("sso is not included in your plan.");
    }
  });

  test("renders nothing while the first state loads", () => {
    expect(render(undefined, <Gate feature="sso">SSO</Gate>)).toBe("");
  });

  test("speaks the locale of the provider", () => {
    const html = render(licenseWith(), <Gate feature="audit" />, "es-AR");
    expect(html).toContain("audit no está incluido en tu plan.");
    expect(html).toContain(">Mejorar plan</a>");
  });
});

describe("UpgradeButton", () => {
  test("uses the url of the feature, then the default one", () => {
    const initial = licenseWith({ upgradeUrls: { default: UPGRADE, audit: "https://acme.test/audit" } });
    expect(render(initial, <UpgradeButton feature="audit" />)).toContain('href="https://acme.test/audit"');
    expect(render(initial, <UpgradeButton feature="other">Buy</UpgradeButton>)).toContain(`href="${UPGRADE}"`);
  });

  test("renders nothing without a url or with a non-http url", () => {
    expect(render(licenseWith({ upgradeUrls: {} }), <UpgradeButton />)).toBe("");
    expect(render(licenseWith({ upgradeUrls: { default: "javascript:alert(1)" } }), <UpgradeButton />)).toBe("");
  });
});

describe("useLicense", () => {
  function Probe() {
    const license = useLicense();
    return (
      <p>
        {[
          license.state,
          license.has("sso"),
          license.has("audit"),
          license.limit("seats"),
          license.limit("servers"),
          license.graceUntil,
        ].join(",")}
      </p>
    );
  }

  test("exposes the state, has and limit", () => {
    expect(render(licenseWith(), <Probe />)).toBe("<p>valid,true,false,5,Infinity,</p>");
  });

  test("has and limit are closed when the license is not usable", () => {
    expect(render(licenseWith({ state: "expired", features: ["sso"] }), <Probe />)).toBe(
      "<p>expired,false,false,0,0,</p>",
    );
  });

  test("a paused license keeps its features", () => {
    expect(render(licenseWith({ state: "paused" }), <Probe />)).toBe("<p>paused,true,false,5,Infinity,</p>");
  });

  test("fails outside a provider", () => {
    expect(() => renderToStaticMarkup(<Probe />)).toThrow("LicenseProvider");
  });
});
