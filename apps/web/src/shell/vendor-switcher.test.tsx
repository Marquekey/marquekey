import assert from "node:assert/strict";
import { test } from "node:test";
import { ME, render } from "../infra/testing.tsx";

const { CreateVendorEntry, VendorChoice, VendorSwitcher } = await import("./vendor-switcher.tsx");

const TWO = {
  ...ME,
  session: { ...ME.session, vendorId: "ven_2" },
  vendors: [
    {
      membershipId: "mem_1",
      id: "ven_1",
      name: "Acme",
      slug: "acme",
      role: "owner" as const,
      resellerId: null,
      grants: [],
    },
    {
      membershipId: "mem_2",
      id: "ven_2",
      name: "Globex",
      slug: "globex",
      role: "admin" as const,
      resellerId: null,
      grants: [],
    },
  ],
};

test("a member of two vendors sees the selected one in the switcher", () => {
  const html = render(() => <VendorSwitcher me={TWO} />);
  assert.match(html, /Globex/);
  assert.match(html, /aria-label="Vendor: Globex. Switch vendor"/);
});

test("in self-hosted with a single vendor the switcher is not shown", () => {
  assert.equal(
    render(() => <VendorSwitcher me={ME} />),
    "",
  );
});

const CLOUD_OPTIONS = {
  passkeysEnabled: false,
  socialProviders: [],
  credentialRules: { minLength: 12 },
  turnstileSiteKey: null,
  isCloud: true,
};

test("in cloud the switcher is shown also with a single vendor", () => {
  const html = render(() => <VendorSwitcher me={ME} />, {
    seed: (client) => {
      client.setQueryData(["auth-options"], CLOUD_OPTIONS);
      client.setQueryData(["cloud-vendors"], { data: [{ ...ME.vendors[0], plan: "dev" }] });
    },
  });
  assert.match(html, /Acme/);
});

test("in cloud the switcher stays when the list of vendors is not available", () => {
  const html = render(() => <VendorSwitcher me={ME} />, {
    seed: (client) => client.setQueryData(["auth-options"], CLOUD_OPTIONS),
  });
  assert.match(html, /Vendor: Acme/);
});

test("in self-hosted the list of cloud vendors is ignored", () => {
  const html = render(() => <VendorSwitcher me={ME} />, {
    seed: (client) => client.setQueryData(["cloud-vendors"], { data: [{ ...ME.vendors[0], plan: "dev" }] }),
  });
  assert.equal(html, "");
});

test("without a selected vendor the account chooses one of its vendors", () => {
  const html = render(() => <VendorChoice me={{ ...TWO, session: { ...TWO.session, vendorId: null } }} />);
  assert.match(html, /Choose a vendor/);
  assert.match(html, /Acme/);
  assert.match(html, /Globex/);
});

const DEV_VENDOR = {
  id: "ven_1",
  membershipId: "mem_1",
  name: "Acme",
  role: "owner" as const,
  plan: "dev",
  status: "active",
  blocksNewVendor: true,
  isCurrent: true,
};

function entry(blocking: typeof DEV_VENDOR | null) {
  return render(() => (
    <CreateVendorEntry blocking={blocking} isBusy={false} onCreate={() => {}} onBilling={() => {}} />
  ));
}

test("the owner of a Dev vendor sees Create a vendor disabled, why, and the way to its Billing", () => {
  const html = entry(DEV_VENDOR);
  assert.match(html, /<button[^>]*disabled=""[^>]*aria-describedby="([^"]+)"[^>]*>.*?Create a vendor/);
  const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1] ?? "";
  assert.match(html, new RegExp(`<p id="${describedBy}"[^>]*>Every vendor starts on the Dev plan`));
  assert.match(html, /Move Acme to a paid plan from its Billing/);
  assert.match(html, /Open Billing of Acme/);
});

test("without a vendor that holds the Dev plan, Create a vendor opens the dialog", () => {
  const html = entry(null);
  assert.match(html, /Create a vendor/);
  assert.doesNotMatch(html, /disabled=""/);
  assert.doesNotMatch(html, /Billing/);
});

test("the owner of a paid vendor that goes back to Dev is told to keep its plan", () => {
  const html = entry({ ...DEV_VENDOR, plan: "starter" });
  assert.match(html, /Acme goes back to Dev at the end of its period/);
  assert.match(html, /Keep its plan from its Billing/);
});
