import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT, ACTIVATION, DETAIL, LICENSE } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { OwnTrial, PortalLicense, PortalLicenseDetail, PublicLinks } from "../infra/types.ts";

const { Page: HomePage } = await import("../home/home.page.tsx");
const { Page: DetailPage } = await import("./license.page.tsx");
const { activationsQuery, brandQuery, licenseQuery, licensesQuery, linksQuery, meQuery, ownTrialsQuery } = await import(
  "../infra/queries.ts"
);
const { licenseState } = await import("./license-state.ts");

const LINKS = {
  storeUrl: "https://shop.example.test/acme",
  portalUrl: "https://portal.example.test/acme",
  salesContactUrl: "https://shop.example.test/acme/contact",
  supportUrl: null as string | null,
};

function paged<T>(data: T[]) {
  return { pages: [{ data, nextCursor: null }], pageParams: [""] };
}

function seedList(licenses: PortalLicense[], signedIn = true) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, signedIn ? ACCOUNT : null);
    client.setQueryData(licensesQuery(null).queryKey, paged(licenses));
  };
}

function seedDetail(license: PortalLicenseDetail, links: PublicLinks = LINKS, activation = ACTIVATION) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(linksQuery("acme").queryKey, links);
    client.setQueryData(licenseQuery(license.id).queryKey, license);
    client.setQueryData(activationsQuery(license.id).queryKey, paged([activation]));
  };
}

function renderDetail(license: PortalLicenseDetail, links: PublicLinks = LINKS, activation = ACTIVATION) {
  return render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: seedDetail(license, links, activation),
  });
}

const SUBSCRIPTION = DETAIL.subscription ?? {
  status: "active",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  lastPaymentError: null,
  lastPaymentFailedAt: null,
};

const VIEWER: PortalLicenseDetail = {
  ...DETAIL,
  isManager: false,
  canChange: false,
  canManageBilling: false,
  canUploadOffline: false,
  canActivateOffline: false,
  canDeactivateOffline: false,
  canCreateActivationLink: false,
};

test("the list shows the renewal, the masked key and a link to each license", () => {
  const html = render(HomePage, { seed: seedList([LICENSE]) });
  assert.match(html, /Acme Server/);
  assert.match(html, /Renews on/);
  assert.match(html, /mk_lic_test_AbCd/);
  assert.match(html, /3 instances/);
  assert.match(html, /href="\/\$slug\/licenses\/\$licenseId"|href="\/acme\/licenses\/lic_1"/);
});

test("a signed-out visitor is sent to sign in", () => {
  const html = render(HomePage, { seed: seedList([], false) });
  assert.match(html, /data-navigate="\/sign-in"/);
});

test("an empty account says there are no licenses", () => {
  const html = render(HomePage, { seed: seedList([]) });
  assert.match(html, /No licenses yet/);
});

test("a manager sees the key rotation, the actions and the deactivation of a lost instance", () => {
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(DETAIL) });
  assert.match(html, /Rotate and email a new key/);
  assert.match(html, /Change plan/);
  assert.match(html, /Manage billing/);
  assert.match(html, /Deactivate lost instance/);
  assert.match(html, /erp\.initech\.test/);
  assert.match(html, /1 of 3 in use/);
  assert.match(html, /Reports/);
  assert.match(html, /4 of 10/);
  assert.match(html, /Highest recently: 7/);
  assert.doesNotMatch(html, /Only managers can rotate/);
});

test("a viewer sees the license and the instances but no management action", () => {
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(VIEWER) });
  assert.match(html, /erp\.initech\.test/);
  assert.match(html, /Only managers can rotate the key/);
  assert.match(html, /Ask a manager of Initech/);
  assert.doesNotMatch(html, /Rotate and email a new key/);
  assert.doesNotMatch(html, /Deactivate lost instance/);
  assert.doesNotMatch(html, /Change plan/);
  assert.doesNotMatch(html, /Manage billing/);
  assert.doesNotMatch(html, /Upgrade/);
});

test("the key is never shown in full", () => {
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(DETAIL) });
  assert.match(html, /only sent by email/);
  assert.doesNotMatch(html, /mk_lic_test_AbCd[A-Za-z0-9]/);
});

test("without a live subscription a manager can renew and upgrade in the store", () => {
  const lapsed: PortalLicenseDetail = {
    ...DETAIL,
    canChange: false,
    canRenew: true,
    canUpgrade: true,
    subscription: { ...SUBSCRIPTION, status: "canceled" },
  };
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(lapsed) });
  assert.match(html, />Renew</);
  assert.match(html, /href="https:\/\/shop\.example\.test\/acme\/buy\?license=lic_1"/);
  assert.doesNotMatch(html, /Change plan/);
});

test("a sales license offers contact sales instead of a checkout", () => {
  const sales: PortalLicenseDetail = {
    ...DETAIL,
    channel: "sales",
    canChange: false,
    subscription: null,
    canManageBilling: false,
  };
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(sales) });
  assert.match(html, /Contact sales/);
  assert.doesNotMatch(html, />Renew</);
  assert.doesNotMatch(html, />Upgrade</);
});

test("a failed payment and a scheduled change are announced", () => {
  const license: PortalLicenseDetail = {
    ...DETAIL,
    subscription: { ...SUBSCRIPTION, lastPaymentError: "Your card was declined." },
    scheduledChange: {
      effectiveAt: "2099-12-01T00:00:00.000Z",
      instances: 2,
      storePlanId: null,
      interval: null,
      supportLevel: "community",
    },
  };
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(license) });
  assert.match(html, /Your card was declined\./);
  assert.match(html, /changes to 2 instances/);
});

test("a closed portal shows the closed page instead of the license", () => {
  const html = render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: seedDetail(DETAIL, { ...LINKS, portalUrl: null }),
  });
  assert.match(html, /The portal is closed right now/);
  assert.doesNotMatch(html, /Rotate and email/);
});

test("license state follows the status and the contract end", () => {
  const now = new Date("2100-06-01T00:00:00.000Z").getTime();
  assert.equal(licenseState(LICENSE, now), "expired");
  assert.equal(licenseState({ ...LICENSE, term: "perpetual" }, now), "active");
  assert.equal(licenseState({ ...LICENSE, status: "suspended" }, now), "suspended");
});

test("Renew and Upgrade follow the flags of the API, not the license fields", () => {
  const lapsed: PortalLicenseDetail = { ...DETAIL, canChange: false, subscription: null };
  const retired = renderDetail({ ...lapsed, canRenew: false, canUpgrade: false });
  assert.doesNotMatch(retired, />Renew</);
  assert.doesNotMatch(retired, />Upgrade</);
  const perpetual = renderDetail({ ...lapsed, term: "perpetual", canUpgrade: false, canExtend: true });
  assert.doesNotMatch(perpetual, />Upgrade</);
  const offered = renderDetail({ ...lapsed, canRenew: true, canUpgrade: true });
  assert.match(offered, />Renew</);
  assert.match(offered, />Upgrade</);
});

test("a license that no longer serves offers no activation link, activation without network or bundle", () => {
  const offline = { ...ACTIVATION, isOffline: true };
  const serving = renderDetail(DETAIL, LINKS, offline);
  assert.match(serving, /Create activation link/);
  assert.match(serving, /Activate without network/);
  assert.match(serving, /Download activation file/);
  const suspended = renderDetail(
    {
      ...DETAIL,
      status: "suspended",
      canCreateActivationLink: false,
      canActivateOffline: false,
      canDownloadBundle: false,
    },
    LINKS,
    offline,
  );
  assert.doesNotMatch(suspended, /Create activation link/);
  assert.doesNotMatch(suspended, /Activate without network/);
  assert.match(suspended, /Deactivate without network/);
  assert.doesNotMatch(suspended, /Download activation file/);
});

test("a trial started from the product offers nothing without network", () => {
  const html = renderDetail({
    ...DETAIL,
    channel: "trial",
    term: "trial",
    canUploadOffline: false,
    canActivateOffline: false,
    canDeactivateOffline: false,
  });
  assert.doesNotMatch(html, /without network/);
});

test("links of the API that are not http are never rendered as actions", () => {
  const sales: PortalLicenseDetail = { ...DETAIL, channel: "sales", canChange: false, subscription: null };
  const html = renderDetail(sales, { ...LINKS, salesContactUrl: "javascript:alert(1)" });
  assert.doesNotMatch(html, /Contact sales/);
  assert.doesNotMatch(html, /javascript:/);
});

test("a license of a payment source offers the provider's billing page and neither a renewal nor a store upgrade", () => {
  const provider: PortalLicenseDetail = { ...DETAIL, channel: "provider", canChange: false, canManageBilling: true };
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(provider) });
  assert.match(html, /Manage billing/);
  assert.doesNotMatch(html, />Renew</);
  assert.doesNotMatch(html, />Upgrade</);
  assert.doesNotMatch(html, /Change plan/);
  const withoutBilling: PortalLicenseDetail = { ...provider, canManageBilling: false };
  const hidden = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(withoutBilling) });
  assert.doesNotMatch(hidden, /Manage billing/);
});

const TRIAL_LICENSE: PortalLicenseDetail = {
  ...DETAIL,
  channel: "trial",
  term: "trial",
  canChange: false,
  subscription: null,
  canManageBilling: false,
};

function seedTrial(trial: Partial<OwnTrial>, license: PortalLicenseDetail = TRIAL_LICENSE) {
  return (client: QueryClient) => {
    seedDetail(license)(client);
    client.setQueryData(ownTrialsQuery.queryKey, {
      data: [
        {
          id: "trl_1",
          licenseId: license.id,
          endsAt: "2099-12-01T00:00:00.000Z",
          convertedAt: null,
          selfExtendedAt: null,
          extensionDays: 14,
          canExtend: true,
          ...trial,
        },
      ],
    });
  };
}

test("a manager of a trial can extend it once", () => {
  const html = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedTrial({}) });
  assert.match(html, /Your trial/);
  assert.match(html, /The trial ends on/);
  assert.match(html, /Extend by 14 days/);
  const single = render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: seedTrial({ extensionDays: 1 }),
  });
  assert.match(single, /Extend by 1 day</);
  const used = render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: seedTrial({ canExtend: false, selfExtendedAt: "2099-01-01T00:00:00.000Z" }),
  });
  assert.doesNotMatch(used, /Extend by/);
  assert.match(used, /already extended this trial/);
});

test("a converted trial and a license that is not a trial show no trial card", () => {
  const converted = render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: seedTrial({ convertedAt: "2099-01-01T00:00:00.000Z", canExtend: false }),
  });
  assert.doesNotMatch(converted, /Your trial/);
  const store = render(DetailPage, { params: { slug: "acme", licenseId: "lic_1" }, seed: seedDetail(DETAIL) });
  assert.doesNotMatch(store, /Your trial/);
});

test("the text overrides of the portal replace the headline, add the footer and say why it is closed", () => {
  const brand = {
    configured: true,
    name: "Acme",
    supportEmail: null,
    supportUrl: null,
    assets: { logoLight: null, logoDark: null, favicon: null },
    texts: {
      "portal.headline": "Your Acme licenses",
      "portal.footer": "Acme Inc, 1 Main St",
      "portal.closed": "Back Monday",
    },
    poweredBy: null,
  };
  const seed = (client: QueryClient) => {
    seedList([LICENSE])(client);
    client.setQueryData(brandQuery(null).queryKey, brand);
  };
  assert.match(render(HomePage, { seed }), /Your Acme licenses/);
  const closed = render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: (client) => {
      seedDetail(DETAIL, { ...LINKS, portalUrl: null })(client);
      client.setQueryData(brandQuery("acme").queryKey, brand);
    },
  });
  assert.match(closed, /Back Monday/);
});

test("the instances in use come from the server, not from the loaded rows", () => {
  const html = render(DetailPage, {
    params: { slug: "acme", licenseId: "lic_1" },
    seed: seedDetail({ ...DETAIL, placesInUse: 35 }),
  });
  assert.match(html, /35 of 3 in use/);
});

test("one instance is not pluralised", () => {
  const html = render(HomePage, { seed: seedList([{ ...LICENSE, maxActivations: 1 }]) });
  assert.match(html, /1 instance(?!s)/);
});
