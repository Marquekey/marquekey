import { describe, expect, expectTypeOf, test } from "bun:test";
import {
  ACTIVATION_STATUSES,
  type ActivationStatus,
  activationStatusSchema,
  LICENSE_STATUSES,
  LICENSE_SUSPENSION_REASONS,
  type LicenseStatus,
  type LicenseSuspensionReason,
  licenseStatusSchema,
  licenseSuspensionReasonSchema,
  PLAN_KINDS,
  type PlanKind,
  planKindSchema,
  REFRESH_REASONS,
  type RefreshReason,
  refreshReasonSchema,
  SERVER_STATUSES,
  type ServerStatus,
  serverStatusSchema,
} from "./enums.ts";

describe("wire enums carry exactly the values of their owner spec", () => {
  test("a plan is either a license plan or a reseller plan (01 4.4, 07 5.2.9)", () => {
    expect([...PLAN_KINDS]).toEqual(["license", "reseller"]);
    expectTypeOf<PlanKind>().toEqualTypeOf<"license" | "reseller">();
  });

  test("a license is active, suspended or revoked, and a suspension has one of four reasons (01 4.4)", () => {
    expect([...LICENSE_STATUSES]).toEqual(["active", "suspended", "revoked"]);
    expect([...LICENSE_SUSPENSION_REASONS]).toEqual(["manual", "dispute", "dunning", "refund"]);
    expectTypeOf<LicenseStatus>().toEqualTypeOf<"active" | "suspended" | "revoked">();
    expectTypeOf<LicenseSuspensionReason>().toEqualTypeOf<"manual" | "dispute" | "dunning" | "refund">();
  });

  test("an activation is active or deactivated, with no pending deactivation state (01 4.4, 5.7)", () => {
    expect([...ACTIVATION_STATUSES]).toEqual(["active", "deactivated"]);
    expectTypeOf<ActivationStatus>().toEqualTypeOf<"active" | "deactivated">();
  });

  test("the refresh answers one of four server statuses (01 5.8)", () => {
    expect([...SERVER_STATUSES]).toEqual(["active", "suspended", "ended", "revoked"]);
    expectTypeOf<ServerStatus>().toEqualTypeOf<"active" | "suspended" | "ended" | "revoked">();
  });

  test("the refresh reasons include every suspension reason plus the terminal and operational ones (01 5.8, 05 5.10.3, 07 5.8, 5.9.3)", () => {
    expect<string[]>([...REFRESH_REASONS].sort()).toEqual(
      [
        "manual",
        "dunning",
        "dispute",
        "refund",
        "contract_ended",
        "deactivated",
        "epoch_conflict",
        "revoked",
        "superseded",
        "vendor_closed",
        "lease_not_found",
        "request_expired",
      ].sort(),
    );
    expect(new Set(REFRESH_REASONS).size).toBe(REFRESH_REASONS.length);
    expectTypeOf<LicenseSuspensionReason>().toExtend<RefreshReason>();
  });

  test("a suspended or ended reseller is never a refresh reason (07 5.2.4, 5.2.7)", () => {
    expect<string[]>([...REFRESH_REASONS]).not.toContain("reseller_inactive");
  });
});

describe("an enum schema accepts each value of its list and rejects anything else", () => {
  const cases = [
    { name: "license status", schema: licenseStatusSchema, values: LICENSE_STATUSES },
    { name: "suspension reason", schema: licenseSuspensionReasonSchema, values: LICENSE_SUSPENSION_REASONS },
    { name: "activation status", schema: activationStatusSchema, values: ACTIVATION_STATUSES },
    { name: "server status", schema: serverStatusSchema, values: SERVER_STATUSES },
    { name: "refresh reason", schema: refreshReasonSchema, values: REFRESH_REASONS },
    { name: "plan kind", schema: planKindSchema, values: PLAN_KINDS },
  ];

  for (const { name, schema, values } of cases) {
    test(`a ${name} outside the closed list, in another case, empty or null is rejected`, () => {
      for (const value of values) {
        expect(schema.safeParse(value).success).toBe(true);
      }
      expect(schema.safeParse("pending_deactivation").success).toBe(false);
      expect(schema.safeParse(values[0]?.toUpperCase()).success).toBe(false);
      expect(schema.safeParse("").success).toBe(false);
      expect(schema.safeParse(null).success).toBe(false);
    });
  }
});
