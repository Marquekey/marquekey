import assert from "node:assert/strict";
import { test } from "node:test";
import { infinite, render } from "../infra/testing.tsx";

import type { Artifact } from "./artifacts.queries.ts";

const { Page } = await import("./artifacts.page.tsx");
const { artifactsQuery, artifactStorageQuery } = await import("./artifacts.queries.ts");

const release: Artifact = {
  id: "art_1",
  productId: "prod_1",
  mode: "test",
  name: "Server",
  slug: "server",
  channel: "stable",
  version: "2.4.1",
  notesMd: "",
  access: { states: ["valid", "grace"], plans: [], features: ["sso"], public: false, includeTrials: false },
  status: "published",
  publishedAt: "2026-10-01T00:00:00Z",
  yankedAt: null,
  yankReason: null,
  files: [
    {
      id: "arf_1",
      artifactId: "art_1",
      platform: "linux-amd64",
      resellerId: null,
      filename: "server.tar.gz",
      contentType: "application/gzip",
      size: 1048576,
      sha256: "0".repeat(64),
      storage: "local",
      uploadedAt: "2026-10-01T00:00:00Z",
      createdAt: "2026-10-01T00:00:00Z",
    },
  ],
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
};

test("the release list shows version, channel, status, files and who can download", () => {
  const html = render(Page, {
    seed: (client) => {
      client.setQueryData(artifactsQuery("test", null).queryKey, infinite([release]));
      client.setQueryData(artifactStorageQuery().queryKey, {
        kind: "s3",
        config: { region: "us-east-1", bucket: "releases" },
        hasCredentials: true,
        isDefault: false,
        verifiedAt: null,
        maxFileBytes: 2_147_483_648,
      });
    },
  });
  assert.match(html, /Server/);
  assert.match(html, /2\.4\.1/);
  assert.match(html, /stable/);
  assert.match(html, /Published/);
  assert.match(html, /1 file/);
  assert.match(html, /1 feature/);
  assert.match(html, /Not verified/);
  assert.match(html, /releases/);
});

test("an empty list explains how to start", () => {
  const html = render(Page, {
    seed: (client) => client.setQueryData(artifactsQuery("test", null).queryKey, infinite([])),
  });
  assert.match(html, /No releases in this mode/);
});

test("a withdrawn release keeps its reason and offers no actions", () => {
  const html = render(Page, {
    seed: (client) =>
      client.setQueryData(
        artifactsQuery("test", null).queryKey,
        infinite([
          { ...release, status: "yanked" as const, yankedAt: "2026-10-02T00:00:00Z", yankReason: "Corrupt installer" },
        ]),
      ),
  });
  assert.match(html, /Withdrawn/);
  assert.match(html, /Corrupt installer/);
  assert.doesNotMatch(html, /Actions for Server/);
});
