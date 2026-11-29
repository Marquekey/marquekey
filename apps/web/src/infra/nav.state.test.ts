import assert from "node:assert/strict";
import { test } from "node:test";
import { subjectOf } from "./can.ts";
import { type PageGate, pageStateOf } from "./nav.ts";

const subjectOfRole = (isOperator: boolean, isCloud: boolean) => ({
  subject: subjectOf({ role: "owner", resellerId: null }),
  mode: "test" as const,
  productId: null,
  rules: null,
  isOperator,
  isCloud,
});

const open: PageGate = { permission: null, operation: null, isOperatorOnly: false, isCloudOnly: false };

test("a page of the operator is only for the operator, even for an owner, and open to the operator", () => {
  const page = { ...open, isOperatorOnly: true };
  assert.equal(pageStateOf(page, subjectOfRole(false, false)), "operatorOnly");
  assert.equal(pageStateOf(page, subjectOfRole(false, true)), "operatorOnly");
  assert.equal(pageStateOf(page, subjectOfRole(true, false)), "open");
});

test("a page of the cloud is not found outside the cloud, even for the operator", () => {
  const page = { ...open, isCloudOnly: true };
  assert.equal(pageStateOf(page, subjectOfRole(true, false)), "notFound");
  assert.equal(pageStateOf(page, subjectOfRole(true, true)), "open");
});

test("a page without gates is open", () => {
  assert.equal(pageStateOf(null, subjectOfRole(false, false)), "open");
  assert.equal(pageStateOf(open, subjectOfRole(false, false)), "open");
});
