import assert from "node:assert/strict";
import { test } from "node:test";
import { render, seedMe } from "../infra/testing.tsx";

import type { Snippet } from "./add-to-your-app.queries.ts";

const { Page } = await import("./add-to-your-app.page.tsx");
const queries = await import("./add-to-your-app.queries.ts");
const model = await import("./add-to-your-app.model.ts");
const { productsQuery } = await import("../infra/product.queries.ts");
const { onboardingQuery } = await import("../onboarding/onboarding.queries.ts");

const snippet: Snippet = {
  mode: "test",
  language: "typescript",
  kind: "server",
  code: 'await license.activate({{licenseKey}});\nconst key = "mk_pub_test_abc";',
  server: "https://licenses.example.test",
  publicKeys: { test: "mk_pub_test_abc", live: "mk_pub_live_abc" },
};

const progress = {
  id: "onb_1",
  step: "done" as const,
  skipped: [],
  template: null,
  testLicenseId: null as string | null,
  product: null,
  startedAt: null,
  completedAt: null,
  hasCompleted: true,
};

function seeded(options: { testLicenseId?: string | null } = {}) {
  return (client: Parameters<NonNullable<Parameters<typeof render>[1]>["seed"] & object>[0]) => {
    seedMe(client);
    client.setQueryData(productsQuery("ven_1").queryKey, [{ id: "prod_1", name: "Acme" }]);
    client.setQueryData(onboardingQuery.queryKey, { ...progress, testLicenseId: options.testLicenseId ?? null });
    client.setQueryData(queries.snippetQuery("test", "prod_1", "typescript", "server").queryKey, snippet);
  };
}

test("without a product the page points to the guided setup", () => {
  const html = render(Page, {
    seed: (client) => {
      seedMe(client);
      client.setQueryData(productsQuery("ven_1").queryKey, []);
    },
  });
  assert.match(html, /Create a product first/);
  assert.match(html, /href="\/onboarding"/);
});

test("in test mode the page offers a test key, the code with its marker and the waiting status", () => {
  const html = render(Page, { seed: seeded() });
  assert.match(html, /Create test license/);
  assert.match(html, /activate\(\{\{licenseKey\}\}\)/);
  assert.match(html, /Create a test license above/);
  assert.match(html, /npx marquekey init/);
  assert.match(html, /Waiting for your app/);
  assert.match(html, /role="tablist"/);
  assert.doesNotMatch(html, /mk_lic_/);
});

test("in test mode the page links the quickstart of the language and says the customer pastes the key in production", () => {
  const html = render(Page, { seed: seeded() });
  assert.match(html, /href="https:\/\/docs\.marquekey\.dev\/quickstarts\/typescript"/);
  assert.match(html, /end customer pastes their own key/);
  assert.equal(model.quickstartUrl("go", "cli"), "https://docs.marquekey.com/quickstarts/go-cli");
  assert.equal(model.quickstartUrl("go", "react"), "https://docs.marquekey.com/quickstarts/go");
  assert.equal(model.quickstartUrl("typescript", "desktop"), "https://docs.marquekey.com/quickstarts/electron");
});

test("the key handed over by the wizard fills the code and is forgotten", async () => {
  const handoff = await import("./test-key-handoff.ts");
  handoff.rememberTestKey("prod_1", "mk_lic_test_x");
  assert.equal(handoff.peekTestKey("prod_2"), null);
  const html = render(Page, { seed: seeded({ testLicenseId: "lic_1" }) });
  assert.match(html, /mk_lic_test_x/);
  assert.doesNotMatch(html, /not shown again/);
  handoff.forgetTestKey();
  assert.equal(handoff.peekTestKey("prod_1"), null);
});

test("a vendor with a test license is offered another key instead of a new license", () => {
  const html = render(Page, { seed: seeded({ testLicenseId: "lic_1" }) });
  assert.match(html, /Generate another key/);
  assert.doesNotMatch(html, /Create test license/);
  assert.match(html, /not shown again/);
});

test("the license key goes into the marker only when there is one", () => {
  const code = "activate({{licenseKey}}) // {{licenseKey}}";
  assert.equal(model.fillLicenseKey(code, null), code);
  assert.equal(model.fillLicenseKey(code, "mk_lic_test_x"), 'activate("mk_lic_test_x") // "mk_lic_test_x"');
  assert.equal(model.hasLicenseKeyMarker(code), true);
  assert.equal(model.hasLicenseKeyMarker("activate()"), false);
});

test("React is offered only for TypeScript", () => {
  assert.deepEqual(model.kindsFor("typescript"), ["server", "cli", "desktop", "react"]);
  assert.deepEqual(model.kindsFor("go"), ["server", "cli", "desktop"]);
  assert.equal(model.kindFor("go", "react"), "server");
  assert.equal(model.kindFor("typescript", "react"), "react");
});

test("the first activation message is read from the stream data and rounded to a readable time", () => {
  assert.deepEqual(model.parseFirstVerify('{"elapsedSeconds":125,"source":"cloud"}'), {
    elapsedSeconds: 125,
    source: "cloud",
  });
  assert.equal(model.parseFirstVerify("nope"), null);
  assert.equal(model.parseFirstVerify('{"elapsedSeconds":"x"}'), null);
  assert.deepEqual(model.elapsedParts(30), { unit: "second", value: 30 });
  assert.deepEqual(model.elapsedParts(125), { unit: "minute", value: 2 });
  assert.deepEqual(model.elapsedParts(5400), { unit: "hour", value: 1.5 });
  assert.equal(model.formatElapsed(125, "en"), "2 minutes");
});

test("in an environment the code does not ask for a test license the page does not offer", async () => {
  const { modeStore } = await import("../infra/mode.ts");
  modeStore.set("e_staging" as never);
  try {
    const html = render(Page, { seed: seeded() });
    assert.match(html, /activate\(\{\{licenseKey\}\}\)/);
    assert.doesNotMatch(html, /Create test license/);
    assert.doesNotMatch(html, /Create a test license above/);
  } finally {
    modeStore.set("test");
  }
});
