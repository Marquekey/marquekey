import assert from "node:assert/strict";
import { test } from "node:test";
import { type Contact, defaultCompany, mustChooseCompany } from "./companies.ts";

const viewer = (id: string): Contact => ({ customerId: id, customerName: id, portalRole: "viewer" });
const manager = (id: string): Contact => ({ customerId: id, customerName: id, portalRole: "manager" });

test("a contact linked to several companies must choose even when it manages fewer than two", () => {
  assert.equal(mustChooseCompany([viewer("a"), viewer("b")]), true);
  assert.equal(mustChooseCompany([viewer("a"), manager("b")]), true);
  assert.equal(mustChooseCompany([manager("a")]), false);
});

test("the default company is the first managed one, or a new company when none is managed", () => {
  assert.equal(defaultCompany([viewer("a"), manager("b")], "new"), "b");
  assert.equal(defaultCompany([viewer("a"), viewer("b")], "new"), "new");
  assert.equal(defaultCompany([manager("a")], "new"), null);
});
