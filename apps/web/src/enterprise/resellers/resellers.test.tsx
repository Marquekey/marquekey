import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { infinite, render } from "../../infra/testing.tsx";

const { Page } = await import("./resellers.page.tsx");
const { emissionReportsQuery, resellersQuery } = await import("./resellers.queries.ts");
const { EmissionReportsDialog } = await import("./resellers.reports.tsx");

test("the reseller list shows status, where it runs, its certificate and what the vendor sees", () => {
  const html = render(Page, {
    seed: (client) =>
      client.setQueryData(
        resellersQuery("test").queryKey,
        infinite([
          {
            id: "rsl_1",
            productId: "prod_1",
            mode: "test",
            slug: "acme-partners",
            name: "Acme Partners",
            topology: "tenant",
            status: "suspended",
            vendorAccess: "full",
            ceiling: { features: ["*"], limits: {} },
            planId: null,
            srcHostId: null,
            reportPullUrl: null,
            contactEmail: "ops@partners.example",
            createdAt: "2026-10-01T00:00:00Z",
            issuer: { kid: "rsli_1", status: "active", nbf: "2026-10-01T00:00:00Z", exp: "2027-10-01T00:00:00Z" },
            cutoffAt: null,
          },
          {
            id: "rsl_2",
            productId: "prod_1",
            mode: "test",
            slug: "far-away",
            name: "Far Away",
            topology: "server",
            status: "pending_certificate",
            vendorAccess: "aggregate",
            ceiling: { features: ["reports"], limits: {} },
            planId: null,
            srcHostId: null,
            reportPullUrl: null,
            contactEmail: "ops@far.example",
            createdAt: "2026-10-01T00:00:00Z",
            issuer: null,
            cutoffAt: null,
          },
        ]),
      ),
  });
  assert.match(html, /Acme Partners/);
  assert.match(html, /Suspended/);
  assert.match(html, /On this server/);
  assert.match(html, /Full detail/);
  assert.match(html, /Waiting for its certificate/);
  assert.match(html, /Own server/);
  assert.match(html, /No certificate/);
  assert.match(html, /Totals only/);
});

test("the reports of a reseller show what each month verified, what was rejected and why", () => {
  const reseller = {
    id: "rsl_1",
    productId: "prod_1",
    mode: "test",
    slug: "far-away",
    name: "Far Away",
    topology: "server" as const,
    status: "active" as const,
    vendorAccess: "aggregate" as const,
    ceiling: { features: ["*"], limits: {} },
    planId: null,
    srcHostId: null,
    reportPullUrl: "https://licenses.far.example",
    contactEmail: "ops@far.example",
    createdAt: "2026-10-01T00:00:00Z",
    issuer: null,
    cutoffAt: null,
  };
  const row = {
    resellerId: "rsl_1",
    issuerKid: "rsli_1",
    verifiedAt: "2026-10-02T00:00:00Z",
    createdAt: "2026-10-02T00:00:00Z",
  };
  const html = render(() => <EmissionReportsDialog resellerId="rsl_1" onClose={() => {}} />, {
    seed: (client) => {
      client.setQueryData(resellersQuery("test").queryKey, infinite([reseller]));
      client.setQueryData(
        emissionReportsQuery("rsl_1").queryKey,
        infinite([
          {
            ...row,
            id: "erp_1",
            period: "2026-09",
            source: "pulled",
            status: "valid",
            failureCode: null,
            data: {
              licenses: { active: 41, suspended: 1, createdInPeriod: 7, endedInPeriod: 2 },
              activations: { active: 93, createdInPeriod: 11 },
            },
          },
          {
            ...row,
            id: "erp_2",
            period: "2026-08",
            source: "uploaded",
            status: "invalid",
            failureCode: "issuer_revoked",
            data: null,
          },
        ]),
      );
    },
  });
  assert.match(html, /2026-09/);
  assert.match(html, /Verified/);
  assert.match(html, /From its server/);
  assert.match(html, />41</);
  assert.match(html, /Rejected/);
  assert.match(html, /Its issuer was revoked/);
  assert.match(html, /Bring it from its server/);
  assert.match(html, /Connect to its server/);
});

const OWN_RESELLER = {
  id: "rsl_1",
  productId: "prod_1",
  mode: "test",
  slug: "acme-partners",
  name: "Acme Partners",
  topology: "tenant" as const,
  status: "active" as const,
  vendorAccess: "full" as const,
  ceiling: { features: ["*"], limits: {} },
  planId: "plan_1",
  srcHostId: null,
  reportPullUrl: null,
  contactEmail: "ops@partners.example",
  createdAt: "2026-10-01T00:00:00Z",
  issuer: null,
  cutoffAt: null,
};

test("the reports dialog reads the reseller from the list, so a saved server connection offers to bring the report", () => {
  const reseller = { ...OWN_RESELLER, topology: "server" as const, reportPullUrl: null };
  const dialog = () => <EmissionReportsDialog resellerId="rsl_1" onClose={() => {}} />;
  const seed = (pullUrl: string | null) => (client: QueryClient) => {
    client.setQueryData(resellersQuery("test").queryKey, infinite([{ ...reseller, reportPullUrl: pullUrl }]));
    client.setQueryData(emissionReportsQuery("rsl_1").queryKey, infinite([]));
  };
  const before = render(dialog, { seed: seed(null) });
  assert.match(before, /Connect to its server/);
  assert.doesNotMatch(before, /Bring it from its server/);
  const after = render(dialog, { seed: seed("https://licenses.far.example") });
  assert.match(after, /Bring it from its server/);
  assert.match(after, /Month/);
  assert.match(after, /value="https:\/\/licenses\.far\.example"/);
});

test("a reseller admin sees its own account, never the vendor's New reseller, and the API rule closes Change plan", async () => {
  const { seedVendorMe } = await import("../../infra/testing.tsx");
  const { RULES } = await import("../../infra/testing.tsx");
  const { ruleAllows, subjectOf } = await import("../../infra/can.ts");
  const html = render(Page, {
    seed: (client) => {
      seedVendorMe(client, { role: "admin", resellerId: "rsl_1" });
      client.setQueryData(resellersQuery("test").queryKey, infinite([OWN_RESELLER]));
    },
  });
  assert.doesNotMatch(html, /New reseller/);
  assert.doesNotMatch(html, /Partners that sell your product/);
  assert.match(html, /Your reseller account/);
  const changePlan = RULES.find((rule) => rule.operationId === "resellers.changePlan");
  const reseller = subjectOf({ role: "admin", resellerId: "rsl_1" });
  const vendorAdmin = subjectOf({ role: "admin", resellerId: null });
  assert.equal(ruleAllows(changePlan, reseller, "test", true, "prod_1"), false);
  assert.equal(ruleAllows(changePlan, vendorAdmin, "test", true, "prod_1"), true);
  const owner = render(Page, {
    seed: (client) => client.setQueryData(resellersQuery("test").queryKey, infinite([OWN_RESELLER])),
  });
  assert.match(owner, /New reseller/);
});

const { MembersDialog } = await import("./resellers.dialogs.tsx");
const { ServerDialog } = await import("./resellers.server.tsx");
const { resellerInvitationsQuery, resellerMembersQuery } = await import("./resellers.queries.ts");

const SERVER_RESELLER = {
  id: "rsl_9",
  productId: "prod_1",
  mode: "test",
  slug: "own-server",
  name: "Own Server",
  topology: "server",
  status: "active",
  vendorAccess: "full",
  ceiling: { features: ["*"], limits: {} },
  planId: null,
  srcHostId: null,
  reportPullUrl: null,
  contactEmail: "ops@own.example",
  createdAt: "2026-10-01T00:00:00Z",
  issuer: { kid: "rsli_9", status: "active", nbf: "2026-10-01T00:00:00Z", exp: "2027-10-01T00:00:00Z" },
  cutoffAt: null,
} as const;

function member(index: number) {
  return {
    userId: `usr_${index}`,
    name: `Member ${index}`,
    email: `m${index}@own.example`,
    role: "reseller_sales" as const,
    createdAt: "2026-10-01T00:00:00Z",
  };
}

function seedPeople(client: Parameters<NonNullable<Parameters<typeof render>[1]>["seed"] & object>[0]) {
  client.setQueryData(resellerMembersQuery(SERVER_RESELLER.id).queryKey, {
    pages: [
      { data: Array.from({ length: 50 }, (_, index) => member(index)), nextCursor: "c1" },
      { data: [member(50)], nextCursor: null },
    ],
    pageParams: [null, "c1"],
  });
  client.setQueryData(resellerInvitationsQuery(SERVER_RESELLER.id).queryKey, infinite([]));
}

test("without resellers.issuers the people of a reseller can be seen and removed but not added", () => {
  const locked = render(
    () => <MembersDialog reseller={SERVER_RESELLER as never} isLocked onClose={() => undefined} />,
    { seed: seedPeople },
  );
  assert.match(locked, /Member 50/);
  assert.match(locked, /Remove/);
  assert.doesNotMatch(locked, /Send invitation|Add existing account/);
  const open = render(
    () => <MembersDialog reseller={SERVER_RESELLER as never} isLocked={false} onClose={() => undefined} />,
    { seed: seedPeople },
  );
  assert.match(open, /Send invitation/);
  assert.equal(open.match(/<dialog/g)?.length, 2);
});

test("without resellers.issuers the server dialog installs only the renewal of the certified issuer", () => {
  const renewal = render(() => <ServerDialog reseller={SERVER_RESELLER as never} isLocked onClose={() => undefined} />);
  assert.match(renewal, /Drop the certificate file/);
  const pending = render(() => (
    <ServerDialog
      reseller={{ ...SERVER_RESELLER, issuer: { ...SERVER_RESELLER.issuer, status: "pending" } } as never}
      isLocked
      onClose={() => undefined}
    />
  ));
  assert.doesNotMatch(pending, /Drop the certificate file/);
  assert.match(pending, /only install the renewed certificate/);
});

test("a new exchange token is generated only after a confirmation", () => {
  const html = render(() => (
    <ServerDialog reseller={SERVER_RESELLER as never} isLocked={false} onClose={() => undefined} />
  ));
  assert.equal(html.match(/<dialog/g)?.length, 2);
});

test("only the owner sees the button that generates a new exchange token", async () => {
  const { seedVendorMe } = await import("../../infra/testing.tsx");
  const dialog = () => <ServerDialog reseller={SERVER_RESELLER as never} isLocked={false} onClose={() => undefined} />;
  assert.match(render(dialog), /Generate a new token/);
  const admin = render(dialog, { seed: (client) => seedVendorMe(client, { role: "admin", resellerId: null }) });
  assert.match(admin, /Exchange token/);
  assert.doesNotMatch(admin, /Generate a new token/);
});

test("a taken slug is marked on the slug field of the New reseller form and not repeated as a general alert", async () => {
  const { ApiError } = await import("@marquekey/ui/api-error.ts");
  const { fieldMessageOf } = await import("@marquekey/ui/api-error.ts");
  const { FormError, markFieldErrorShown } = await import("@marquekey/ui/form.tsx");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const taken = new ApiError(409, {
    code: "reseller_exists",
    message: "another reseller of this product and mode has this slug",
    setting: "slug",
  });
  const shown = fieldMessageOf(taken, "slug") ?? "";
  assert.match(shown, /has this slug/);
  const unmark = markFieldErrorShown(shown);
  try {
    assert.match(renderToStaticMarkup(<FormError error={taken} />), /<p[^>]*role="alert"[^>]*hidden/);
  } finally {
    unmark();
  }
});
