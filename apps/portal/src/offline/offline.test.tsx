import assert from "node:assert/strict";
import { test } from "node:test";
import { createDeactivationRequest, generateSigningKey, publicKeyToJwk, type RequestKey } from "@marquekey/format/sign";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT, LICENSE } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { PortalLicense } from "../infra/types.ts";

const { Page } = await import("./offline.page.tsx");
const { LicenseActions } = await import("../licenses/license.actions.tsx");
const { licensesQuery, meQuery } = await import("../infra/queries.ts");
const { requestFromText } = await import("./offline.decode.ts");

const NOW = Math.floor(Date.UTC(2026, 9, 30) / 1000);

async function requestKey(): Promise<RequestKey> {
  const { seed, publicKey } = await generateSigningKey();
  return { jwk: publicKeyToJwk(Buffer.from(publicKey, "base64url")), privateKey: seed };
}

function seeded(licenses: PortalLicense[]) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(licensesQuery("acme").queryKey, {
      pages: [{ data: licenses, nextCursor: null }],
      pageParams: [""],
    });
  };
}

test("a pasted request is read with the whitespace a text box adds", async () => {
  const { token } = await createDeactivationRequest({
    key: await requestKey(),
    product: "prd_1",
    sub: "lic_1",
    epoch: 0,
    now: NOW,
  });
  assert.deepEqual(await requestFromText(`  ${token}\n`), { token, kind: "deactivation" });
});

test("a request file is read by its type and anything else is rejected", async () => {
  const { token } = await createDeactivationRequest({
    key: await requestKey(),
    product: "prd_1",
    sub: "lic_1",
    epoch: 0,
    now: NOW,
  });
  assert.deepEqual(await requestFromText(token), { token, kind: "deactivation" });
  assert.equal(await requestFromText("MKQ1:not-base45"), null);
  assert.equal(await requestFromText("hello"), null);
  assert.equal(await requestFromText("eyJhbGciOiJFZERTQSJ9.e30.c2ln"), null);
});

const FILE_TAB = /role="tab"[^>]*data-value="file"[^>]*>(?:<[^>]*>)*File<\//;

test("the page offers file and text for the licenses a manager can activate without network", () => {
  const other = { ...LICENSE, id: "lic_2", planName: "Team" };
  const html = render(Page, { params: { slug: "acme" }, search: { license: "lic_2" }, seed: seeded([LICENSE, other]) });
  assert.match(html, /Activate without network/);
  assert.match(html, FILE_TAB);
  assert.match(html, /Paste text/);
  assert.match(html, /Pro · Initech/);
  assert.match(html, /Team · Initech/);
});

test("without an eligible license the page explains it, and the license page links to it only when allowed", () => {
  const html = render(Page, {
    params: { slug: "acme" },
    seed: seeded([{ ...LICENSE, canUploadOffline: false }]),
  });
  assert.match(html, /Activation without network is not available here/);
  assert.doesNotMatch(html, FILE_TAB);
  assert.match(
    render(() => <LicenseActions license={LICENSE} />),
    /href="\/acme\/offline"[^>]*>.*Activate without network/,
  );
  assert.doesNotMatch(
    render(() => (
      <LicenseActions
        license={{ ...LICENSE, canUploadOffline: false, canActivateOffline: false, canDeactivateOffline: false }}
      />
    )),
    /without network/,
  );
});

test("a license on the second page of the product is offered without network", () => {
  const second = { ...LICENSE, id: "lic_51", planName: "Second page" };
  const html = render(Page, {
    params: { slug: "acme" },
    seed: (client) => {
      client.setQueryData(meQuery.queryKey, ACCOUNT);
      client.setQueryData(licensesQuery("acme").queryKey, {
        pages: [
          { data: [{ ...LICENSE, canUploadOffline: false }], nextCursor: "c1" },
          { data: [second], nextCursor: null },
        ],
        pageParams: ["", "c1"],
      });
    },
  });
  assert.match(html, FILE_TAB);
  assert.doesNotMatch(html, /not available here/);
});
