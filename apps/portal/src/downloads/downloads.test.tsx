import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryClient } from "@tanstack/react-query";
import { ACCOUNT, DETAIL } from "../infra/fixtures.ts";
import { render } from "../infra/testing.tsx";
import type { PortalRelease } from "../infra/types.ts";

const { Page } = await import("./downloads.page.tsx");
const { LicenseDownloadsLink } = await import("../licenses/license.downloads.tsx");
const { downloadsQuery, licenseQuery, meQuery } = await import("../infra/queries.ts");

const RELEASE: PortalRelease = {
  id: "art_1",
  name: "Server",
  slug: "server",
  channel: "stable",
  version: "1.4.0",
  notesMd: "Fixes the importer",
  publishedAt: "2026-10-01T00:00:00.000Z",
  files: [
    {
      id: "arf_1",
      platform: "linux-amd64",
      filename: "server-linux-amd64.tar.gz",
      size: 2_097_152,
      sha256: "ab".repeat(32),
    },
  ],
};

function seed(releases: PortalRelease[]) {
  return (client: QueryClient) => {
    client.setQueryData(meQuery.queryKey, ACCOUNT);
    client.setQueryData(licenseQuery(DETAIL.id).queryKey, DETAIL);
    client.setQueryData(downloadsQuery(DETAIL.id).queryKey, { data: releases });
  };
}

const params = { slug: "acme", licenseId: DETAIL.id };

test("a release lists its files with the size, the checksum and a download button", () => {
  const html = render(Page, { seed: seed([RELEASE]), params });
  assert.match(html, /Server 1\.4\.0/);
  assert.match(html, /server-linux-amd64\.tar\.gz/);
  assert.match(html, /2 [KMG]i?B/);
  assert.match(html, new RegExp("ab".repeat(32)));
  assert.match(html, /Download/);
  assert.match(html, /Fixes the importer/);
});

test("no releases shows the empty state", () => {
  assert.match(render(Page, { seed: seed([]), params }), /Nothing to download yet/);
});

test("the license page links to downloads only when the product turned them on", () => {
  assert.match(
    render(() => <LicenseDownloadsLink license={{ ...DETAIL, canDownload: true }} />),
    /See downloads/,
  );
  assert.equal(
    render(() => <LicenseDownloadsLink license={{ ...DETAIL, canDownload: false }} />),
    "",
  );
});

test("the portal follows the http or https link the server signed and refuses anything else", async () => {
  const { signedDownloadHref } = await import("./downloads.page.tsx");
  assert.equal(
    signedDownloadHref("http://minio.lan:9000/bucket/app.tar.gz?X-Amz-Signature=abc"),
    "http://minio.lan:9000/bucket/app.tar.gz?X-Amz-Signature=abc",
  );
  assert.equal(signedDownloadHref("https://cdn.example.test/app.zip"), "https://cdn.example.test/app.zip");
  assert.equal(signedDownloadHref("javascript:alert(1)"), null);
  assert.equal(signedDownloadHref("http://bad host/x"), null);
  assert.equal(signedDownloadHref("not a url"), null);
});

async function withDownloadsError(code: string, license: "off" | "downloads-off" | "pending") {
  const { ApiError } = await import("@marquekey/ui/api-error.ts");
  return render(Page, {
    params,
    seed: (client) => {
      client.setQueryData(meQuery.queryKey, ACCOUNT);
      const error = new ApiError(404, { code });
      const licenseState = client.getQueryCache().build(client, { queryKey: licenseQuery(DETAIL.id).queryKey });
      if (license === "off") {
        licenseState.setState({ status: "error", error, fetchStatus: "idle" });
      }
      if (license === "downloads-off") {
        client.setQueryData(licenseQuery(DETAIL.id).queryKey, { ...DETAIL, canDownload: false });
      }
      client
        .getQueryCache()
        .build(client, { queryKey: downloadsQuery(DETAIL.id).queryKey })
        .setState({ status: "error", error, fetchStatus: "idle" });
    },
  });
}

test("with the portal on and only downloads off the page says downloads are not available", async () => {
  const html = await withDownloadsError("portal_disabled", "downloads-off");
  assert.match(html, /<h1[^>]*>Downloads are not available here<\/h1>/);
  assert.match(html, /Back to the license/);
  assert.doesNotMatch(html, /The portal is closed right now/);
});

test("with downloads off the page says so before the downloads answer", () => {
  const html = render(Page, {
    params,
    seed: (client) => {
      client.setQueryData(meQuery.queryKey, ACCOUNT);
      client.setQueryData(licenseQuery(DETAIL.id).queryKey, { ...DETAIL, canDownload: false });
    },
  });
  assert.match(html, /Downloads are not available here/);
});

test("with the portal closed the page keeps the closed-portal text", async () => {
  const html = await withDownloadsError("portal_disabled", "off");
  assert.match(html, /The portal is closed right now/);
  assert.doesNotMatch(html, /Downloads are not available here/);
});

test("while the license loads a portal_disabled answer waits instead of saying the portal is closed", async () => {
  const html = await withDownloadsError("portal_disabled", "pending");
  assert.doesNotMatch(html, /The portal is closed right now|Downloads are not available here/);
});
