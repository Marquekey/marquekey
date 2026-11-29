import { expect, test } from "bun:test";
import { versionReaches } from "./trust.versions.ts";

test.each([
  ["2.0.0", "2.0.0", true],
  ["2.0.1", "2.0.0", true],
  ["v2.1.0", "2.0.0", true],
  ["1.9.9", "2.0.0", false],
  ["10.0.0", "9.0.0", true],
  ["2.0.0-rc.1", "2.0.0", false],
  ["2.0.0", "2.0.0-rc.1", true],
  ["2.0.0-rc.10", "2.0.0-rc.2", true],
  ["2.0.0+build.5", "2.0.0", true],
])("semver %s against %s", (version, min, expected) => {
  expect(versionReaches(version, min)).toBe(expected);
});

test.each([
  ["2026.11-stable", "2026.11", true],
  ["2026.10-stable", "2026.11", false],
  ["build-731", "build-7", true],
  ["1.2", "1.2.0", false],
])("a version that is not semver matches by prefix: %s against %s", (version, min, expected) => {
  expect(versionReaches(version, min)).toBe(expected);
});

test("an activation that reported no version never reaches a minimum", () => {
  expect(versionReaches(null, "1.0.0")).toBe(false);
});
