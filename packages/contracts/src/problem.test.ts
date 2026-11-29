import { expect, test } from "bun:test";
import { problemSchema } from "./problem.ts";

const problem = {
  code: "plan_limit_reached",
  message: "The plan limit was reached",
  docUrl: "https://docs.marquekey.com/errors/plan_limit_reached",
  nextStep: "Upgrade the plan",
};

test("a problem keeps the extra details of the error", () => {
  const parsed = problemSchema.parse({ ...problem, limit: 5 });
  expect(parsed.limit).toBe(5);
});

test("a problem without next step or docUrl is rejected", () => {
  expect(problemSchema.safeParse({ ...problem, nextStep: undefined }).success).toBe(false);
  expect(problemSchema.safeParse({ ...problem, docUrl: undefined }).success).toBe(false);
});
