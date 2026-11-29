import assert from "node:assert/strict";
import { test } from "node:test";
import { render } from "../infra/testing.tsx";

const { LimitsSection } = await import("./plans.sections.tsx");
const { unavailableLimitCodes } = await import("./plans.terms.ts");

const CATALOG = [
  { id: "lim_1", code: "seats", featureCode: null, unit: null, archivedAt: null },
  { id: "lim_2", code: "nodes", featureCode: "cluster", unit: null, archivedAt: null },
] as never;

function section(values: Record<string, string>, enabled: string[], errors: Record<string, string> = {}) {
  return render(() => (
    <LimitsSection
      catalog={CATALOG}
      values={values}
      onChange={() => undefined}
      enabledCodes={new Set(enabled)}
      errors={errors}
    />
  ));
}

test("a limit that is on with a value that is not a whole number shows the error next to its field", () => {
  const html = section({ seats: "1,000" }, []);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /Write a whole number/);
  assert.doesNotMatch(section({ seats: "1000" }, []), /Write a whole number/);
});

test("a limit whose feature is off is not checked for its value", () => {
  assert.doesNotMatch(section({ nodes: "x" }, []), /Write a whole number/);
  assert.deepEqual(
    [
      ...unavailableLimitCodes(
        [
          { code: "nodes", featureCode: "cluster" },
          { code: "seats", featureCode: null },
        ],
        new Set(),
      ),
    ],
    ["nodes"],
  );
  assert.deepEqual([...unavailableLimitCodes([{ code: "nodes", featureCode: "cluster" }], new Set(["cluster"]))], []);
});

test("a limit above the ceiling shows the server error next to its field", () => {
  const html = section({ seats: "9" }, [], { seats: "the terms exceed the ceiling" });
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /the terms exceed the ceiling/);
});
