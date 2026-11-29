import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCount } from "../infra/amounts.ts";
import { ceilingOfCertificate, ceilingViolations, daysOf, secondsOfDays } from "./plans.terms.ts";

function token(claims: object) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "EdDSA" })}.${encode(claims)}.sig`;
}

test("the ceiling comes from the certificate claims", () => {
  const ceiling = ceilingOfCertificate(token({ features: ["sso"], limits: { seats: 10 }, mdl: 100, mac: 5, grace: 0 }));
  assert.deepEqual(ceiling, { features: ["sso"], limits: { seats: 10 }, mdl: 100, mac: 5, grace: 0 });
  assert.equal(ceilingOfCertificate("not-a-token"), null);
});

test("terms above the ceiling are reported", () => {
  const ceiling = { features: ["sso"], limits: { seats: 10 }, mdl: 0, mac: 5, grace: 0 };
  const violations = ceilingViolations(ceiling, {
    features: ["sso", "audit"],
    limits: { seats: 11 },
    maxActivations: 6,
  });
  assert.deepEqual(
    violations.map((violation) => `${violation.kind}:${violation.key}`),
    ["feature:audit", "limit:seats", "activations:null"],
  );
  assert.deepEqual(ceilingViolations(null, { features: ["x"], limits: {}, maxActivations: 99 }), []);
  assert.deepEqual(
    ceilingViolations({ ...ceiling, features: ["*"] }, { features: ["anything"], limits: {}, maxActivations: 1 }),
    [],
  );
});

test("durations and counts convert both ways", () => {
  assert.equal(secondsOfDays(daysOf(90 * 86_400)), 90 * 86_400);
  assert.equal(parseCount(" 12 "), 12);
  assert.equal(parseCount("1.5"), null);
  assert.equal(parseCount(""), null);
});

test("the plan body converts days, keeps every limit of the form and rejects bad input", async () => {
  const { buildPlanBody } = await import("./plans.terms.ts");
  const form = {
    name: "Pro",
    sellable: true,
    maxActivations: "3",
    documentDays: "30",
    offlineDays: "",
    graceDays: "7",
    holdsPlace: false,
    termDefault: "fixed" as const,
    features: ["sso"],
    wildcard: false,
    limits: { seats: 10, gone: 1 },
    metadata: "",
  };
  const messages = { activations: "activations", metadata: "metadata" };
  const body = buildPlanBody(form, messages);
  assert.equal(body.documentSeconds, 30 * 86_400);
  assert.equal(body.offlineDocumentSeconds, null);
  assert.deepEqual(body.limits, { seats: 10, gone: 1 });
  assert.throws(() => buildPlanBody({ ...form, maxActivations: "0" }, messages), /activations/);
  assert.throws(() => buildPlanBody({ ...form, metadata: "{" }, messages), /metadata/);
});

test("the violations of a ceiling error map to their fields", async () => {
  const { ApiError } = await import("@marquekey/ui/api-error.ts");
  const { serverFieldErrors } = await import("./plans.terms.ts");
  const error = new ApiError(422, {
    code: "reseller_ceiling_exceeded",
    message: "over the ceiling",
    violations: [
      { kind: "activations", key: null, value: 9, max: 5 },
      { kind: "limit", key: "seats", value: 9, max: 5 },
      { kind: "feature", key: "sso", value: null, max: null },
    ],
  });
  const describe = (violation: { kind: string; key: string | null; max: number | null }) =>
    `${violation.kind} ${violation.key ?? ""} ${violation.max ?? ""}`.trim();
  assert.deepEqual(serverFieldErrors(error, describe), {
    activations: "over the ceiling. activations  5",
    limits: { seats: "over the ceiling. limit seats 5" },
    features: { sso: "over the ceiling. feature sso" },
  });
  assert.equal(serverFieldErrors(new ApiError(409, { code: "other" }), describe).activations, undefined);
});

test("a new plan holds the place of a deactivated instance by default", async () => {
  const { initialPlanForm } = await import("./plans.terms.ts");
  assert.equal(initialPlanForm(null).holdsPlace, true);
});

test("a ceiling error stays on a field only while the user has not changed it since the save", async () => {
  const { firstViolationKey, unchangedFieldErrors } = await import("./plans.terms.ts");
  const errors = { activations: "over", limits: { seats: "over", nodes: "over" }, features: { sso: "over" } };
  const submitted = { maxActivations: "9", limitValues: { seats: "9", nodes: "4" }, features: ["sso"] };
  assert.deepEqual(unchangedFieldErrors(errors, submitted, submitted), errors);
  assert.deepEqual(
    unchangedFieldErrors(errors, submitted, {
      maxActivations: "5",
      limitValues: { seats: "9", nodes: "3" },
      features: [],
    }),
    { activations: undefined, limits: { seats: "over" }, features: {} },
  );
  assert.equal(firstViolationKey(errors), "activations");
  assert.equal(firstViolationKey({ activations: undefined, limits: {}, features: { sso: "over" } }), "feature:sso");
});
