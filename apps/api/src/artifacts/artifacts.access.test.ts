import { expect, test } from "bun:test";
import {
  type AccessDecision,
  type ArtifactAccess,
  DEFAULT_ACCESS,
  evaluateAccess,
  type LicenseFacts,
  stateOf,
} from "./artifacts.access.ts";

const NOW = new Date("2026-06-15T12:00:00Z");
const END = new Date("2026-06-01T00:00:00Z");
const GRACE = 20 * 86_400;

const license = (changes: Partial<LicenseFacts> = {}): LicenseFacts => ({
  status: "active",
  term: "subscription",
  contractEndsAt: new Date("2026-12-01T00:00:00Z"),
  graceSeconds: GRACE,
  planId: "plan_pro",
  features: ["sso", "audit"],
  ...changes,
});

const rule = (changes: Partial<ArtifactAccess> = {}): ArtifactAccess => ({ ...DEFAULT_ACCESS, ...changes });
const released = (publishedAt: string | null = "2026-03-01T00:00:00Z") => ({
  publishedAt: publishedAt === null ? null : new Date(publishedAt),
});
const allowed: AccessDecision = { allowed: true };
const missing = (rule: Exclude<AccessDecision, { allowed: true }>["missing"]): AccessDecision => ({
  allowed: false,
  missing: rule,
});

const CASES: {
  name: string;
  rule: ArtifactAccess;
  license: LicenseFacts | null;
  at?: string;
  release?: string | null;
  expect: AccessDecision;
}[] = [
  { name: "valid license with the default rule", rule: rule(), license: license(), expect: allowed },
  {
    name: "perpetual license is always valid",
    rule: rule(),
    license: license({ term: "perpetual", contractEndsAt: null }),
    expect: allowed,
  },
  { name: "no license and a private rule", rule: rule(), license: null, expect: missing("license") },
  { name: "no license and a public rule", rule: rule({ public: true }), license: null, expect: allowed },
  {
    name: "public rule ignores the license state",
    rule: rule({ public: true }),
    license: license({ status: "revoked" }),
    expect: allowed,
  },
  {
    name: "suspended never downloads",
    rule: rule({ states: ["valid", "grace", "expired"] }),
    license: license({ status: "suspended" }),
    expect: missing("standing"),
  },
  {
    name: "revoked never downloads",
    rule: rule({ states: ["valid", "grace", "expired"] }),
    license: license({ status: "revoked" }),
    expect: missing("standing"),
  },
  { name: "grace is allowed by default", rule: rule(), license: license({ contractEndsAt: END }), expect: allowed },
  {
    name: "grace needs the grace state",
    rule: rule({ states: ["valid"] }),
    license: license({ contractEndsAt: END }),
    expect: missing("state"),
  },
  {
    name: "expired is refused by default",
    rule: rule(),
    license: license({ contractEndsAt: END }),
    at: "2026-07-15T00:00:00Z",
    expect: missing("state"),
  },
  {
    name: "expired with the state allowed",
    rule: rule({ states: ["valid", "grace", "expired"] }),
    license: license({ contractEndsAt: END }),
    at: "2026-07-15T00:00:00Z",
    expect: allowed,
  },
  {
    name: "expired and published before the contract end",
    rule: rule({ states: ["expired"], publishedBefore: "contract_end" }),
    license: license({ contractEndsAt: END }),
    at: "2026-07-15T00:00:00Z",
    release: "2026-05-31T23:59:59Z",
    expect: allowed,
  },
  {
    name: "expired and published after the contract end",
    rule: rule({ states: ["expired"], publishedBefore: "contract_end" }),
    license: license({ contractEndsAt: END }),
    at: "2026-07-15T00:00:00Z",
    release: "2026-06-02T00:00:00Z",
    expect: missing("published_before"),
  },
  {
    name: "publishedBefore does not limit a valid license",
    rule: rule({ states: ["valid", "expired"], publishedBefore: "contract_end" }),
    license: license(),
    release: "2026-06-10T00:00:00Z",
    expect: allowed,
  },
  {
    name: "a trial is refused without includeTrials",
    rule: rule(),
    license: license({ term: "trial" }),
    expect: missing("trial"),
  },
  {
    name: "a trial with includeTrials",
    rule: rule({ includeTrials: true }),
    license: license({ term: "trial" }),
    expect: allowed,
  },
  { name: "plan in the list", rule: rule({ plans: ["plan_pro", "plan_team"] }), license: license(), expect: allowed },
  { name: "plan outside the list", rule: rule({ plans: ["plan_team"] }), license: license(), expect: missing("plan") },
  {
    name: "empty plan list is no restriction",
    rule: rule({ plans: [] }),
    license: license({ planId: "plan_any" }),
    expect: allowed,
  },
  {
    name: "one of the features is enough",
    rule: rule({ features: ["sso", "scim"] }),
    license: license(),
    expect: allowed,
  },
  { name: "none of the features", rule: rule({ features: ["scim"] }), license: license(), expect: missing("feature") },
  {
    name: "plan and feature are combined with and",
    rule: rule({ plans: ["plan_team"], features: ["sso"] }),
    license: license(),
    expect: missing("plan"),
  },
  {
    name: "plan and feature both met",
    rule: rule({ plans: ["plan_pro"], features: ["sso"] }),
    license: license(),
    expect: allowed,
  },
];

for (const row of CASES) {
  test(`access: ${row.name}`, () => {
    const at = row.at ? new Date(row.at) : NOW;
    const decision = evaluateAccess(
      row.rule,
      row.license,
      released(row.release === undefined ? "2026-03-01T00:00:00Z" : row.release),
      at,
    );
    expect(decision).toEqual(row.expect);
  });
}

test("the state of a license follows its contract end and its grace", () => {
  expect(stateOf(license({ contractEndsAt: END }), new Date("2026-05-31T23:59:59Z"))).toBe("valid");
  expect(stateOf(license({ contractEndsAt: END }), END)).toBe("grace");
  expect(stateOf(license({ contractEndsAt: END }), new Date(END.getTime() + GRACE * 1000 - 1))).toBe("grace");
  expect(stateOf(license({ contractEndsAt: END }), new Date(END.getTime() + GRACE * 1000))).toBe("expired");
  expect(stateOf(license({ status: "suspended" }), NOW)).toBe("never");
});
