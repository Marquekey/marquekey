import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render, seedDeferredMe, seedMe } from "../infra/testing.tsx";

import type { OnboardingProgress } from "./onboarding.queries.ts";

const { Done, Page } = await import("./onboarding.page.tsx");
const queries = await import("./onboarding.queries.ts");
const model = await import("./onboarding.model.ts");

const fresh: OnboardingProgress = {
  id: null,
  step: "product",
  skipped: [],
  template: null,
  testLicenseId: null,
  product: null,
  startedAt: null,
  completedAt: null,
  hasCompleted: false,
};

const product = {
  id: "prod_1",
  slug: "acme",
  name: "Acme",
  saleMode: "sales_led",
  wentLiveAt: null,
} satisfies NonNullable<OnboardingProgress["product"]>;

const template = {
  id: "open-core",
  names: { en: "Open-core with SSO and audit" },
  descriptions: { en: "A free core with paid features." },
  features: [{ code: "sso", labels: { en: "Single sign-on" } }],
  limits: [{ code: "seats", unit: "users", labels: { en: "Seats" } }],
  hasMetadataSchema: false,
  suggestedPlan: { code: "pro", names: { en: "Pro" }, features: ["sso"], limits: { seats: 25 } },
};

test("a vendor that never started lands on the product step with the five steps listed", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(queries.onboardingQuery.queryKey, fresh);
    },
  });
  assert.match(html, /Name your product/);
  for (const label of ["Product", "Catalog", "Plans", "How you sell", "Payments"]) {
    assert.match(html, new RegExp(`>${label}<|${label}</button>`));
  }
  assert.match(html, /Skip and use the default/);
  assert.match(html, /Create product/);
});

test("a saved wizard resumes at its step and only earlier steps can be revisited", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(queries.onboardingQuery.queryKey, { ...fresh, id: "onb_1", step: "catalog", product });
      client.setQueryData(queries.templatesQuery.queryKey, { templates: [template] });
    },
  });
  assert.match(html, /What do you license\?/);
  assert.match(html, /Open-core with SSO and audit/);
  assert.match(html, /aria-current="step"/);
  assert.equal((html.match(/disabled=""/g) ?? []).length >= 3, true);
});

test("a completed wizard shows where to go next", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(queries.onboardingQuery.queryKey, {
        ...fresh,
        id: "onb_1",
        step: "done",
        product,
        completedAt: "2026-10-30T00:00:00Z",
        hasCompleted: true,
        skipped: ["payments"],
      });
    },
  });
  assert.match(html, /Acme is ready in test mode/);
  assert.match(html, /Open the product/);
});

test("the wizard asks for the test license only when it is done and has none", () => {
  const done = { ...fresh, step: "done" as const, product };
  assert.equal(model.needsTestLicense(done), true);
  assert.equal(model.needsTestLicense({ ...done, testLicenseId: "lic_1" }), false);
  assert.equal(model.needsTestLicense({ ...done, step: "payments" }), false);
  assert.equal(model.needsTestLicense({ ...done, product: null }), false);
});

test("the steps are reachable up to the saved one", () => {
  assert.equal(model.isReachable("product", "plans"), true);
  assert.equal(model.isReachable("plans", "plans"), true);
  assert.equal(model.isReachable("sales", "plans"), false);
  assert.equal(model.isReachable("payments", "done"), true);
});

test("hand written features and limits are parsed from one line each", () => {
  assert.deepEqual(model.parseItems("sso, Single sign-on\n\naudit"), [
    { code: "sso", label: "Single sign-on" },
    { code: "audit" },
  ]);
  assert.deepEqual(model.parseLimits("seats, users, Team seats\ngpus"), [
    { code: "seats", unit: "users", label: "Team seats" },
    { code: "gpus" },
  ]);
});

test("prices become minor units and validity days become seconds", () => {
  assert.equal(model.toMinorUnits("49", "usd"), 4900);
  assert.equal(model.toMinorUnits("19,99", "usd"), 1999);
  assert.equal(model.toMinorUnits("1000", "jpy"), 1000);
  assert.equal(model.toMinorUnits("1,500", "usd"), undefined);
  assert.equal(model.toMinorUnits("", "usd"), undefined);
  assert.equal(model.toMinorUnits("-1", "usd"), undefined);
  assert.equal(model.toSeconds("30"), 2_592_000);
  assert.equal(model.toSeconds("1.5"), undefined);
  assert.equal(model.toSeconds("0"), 0);
});

test("the locale picker falls back from region to language to English", () => {
  assert.equal(queries.pick({ en: "Pro", es: "Profesional" }, "es-AR", "x"), "Profesional");
  assert.equal(queries.pick({ en: "Pro" }, "pt-BR", "x"), "Pro");
  assert.equal(queries.pick({}, "en", "x"), "x");
  assert.ok(infinite([]));
});

test("a failed test license shows its error and keeps the link to Add it to your app", () => {
  const html = render(() => (
    <Done result={{ ...fresh, step: "done", product }} licenseError={new Error("license service unavailable")} />
  ));
  assert.match(html, /The test license could not be created/);
  assert.match(html, /license service unavailable/);
  assert.match(html, /Add it to your app/);
  assert.doesNotMatch(
    render(() => <Done result={{ ...fresh, step: "done", product }} />),
    /could not be created/,
  );
});

test("the owner who deferred the second factor runs the wizard in test mode, and a developer only reads it", () => {
  const deferred = render(Page, {
    seed: (client) => {
      seedDeferredMe(client);
      client.setQueryData(queries.onboardingQuery.queryKey, fresh);
    },
  });
  assert.match(deferred, /Name your product/);
  assert.match(deferred, /Create product/);
  assert.doesNotMatch(deferred, /The guided setup is run by an owner or admin/);

  const developer = render(Page, {
    seed: (client) => {
      seedMe(client, "developer");
      client.setQueryData(queries.onboardingQuery.queryKey, fresh);
    },
  });
  assert.match(developer, /The guided setup is run by an owner or admin/);
  assert.doesNotMatch(developer, /Create product/);
});

test("after go-live the shared steps stay closed to a session that cannot change live, and skipping stays open", () => {
  const live = { ...product, wentLiveAt: "2026-10-30T00:00:00Z" };
  const at = (
    step: "product" | "sales",
    seed: (client: Parameters<typeof seedMe>[0]) => void,
    current: OnboardingProgress["product"] = live,
  ) =>
    render(Page, {
      seed: (client) => {
        seed(client);
        client.setQueryData(queries.onboardingQuery.queryKey, { ...fresh, id: "onb_1", step, product: current });
      },
    });
  const deferred = at("sales", (client) => seedDeferredMe(client));
  assert.match(deferred, /This product is live, so this step also changes what customers see/);
  assert.match(deferred, /disabled=""[^>]*type="submit"/);
  assert.match(deferred, /Skip and use the default/);
  const named = at("product", (client) => seedDeferredMe(client));
  assert.match(named, /This product is live/);
  const owner = at("sales", (client) => seedMe(client));
  assert.doesNotMatch(owner, /This product is live/);
  const before = at("sales", (client) => seedDeferredMe(client), product);
  assert.doesNotMatch(before, /This product is live|Your role cannot change/);
});
