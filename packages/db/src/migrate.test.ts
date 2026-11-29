import { expect, test } from "bun:test";
import { MIGRATION_FAILURE_PREFIX, migrationFailure } from "./migrate.ts";

test("a failed migration names the innermost cause on one line after the prefix the installer looks for", () => {
  const postgres = new Error("division by zero");
  const query = new Error("Failed query: \nSELECT 1/0;\nparams: ", { cause: postgres });
  const failure = migrationFailure(query);
  expect(failure.message).toBe(`${MIGRATION_FAILURE_PREFIX}division by zero`);
  expect(failure.cause).toBe(query);
  expect(migrationFailure(new Error('relation\n  "licenses" already exists')).message).toBe(
    `${MIGRATION_FAILURE_PREFIX}relation "licenses" already exists`,
  );
  expect(migrationFailure("lost").message).toBe(`${MIGRATION_FAILURE_PREFIX}lost`);
});
