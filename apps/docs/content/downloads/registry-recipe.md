---
title: Registry recipe with short lived pull tokens
description: Gate pulls from your own container registry with a small token service that checks the license and hands out a pull token that lasts minutes.
---

Marquekey does not run a registry and does not gate pulls from one. Files you publish with [Gate downloads behind a license](/downloads/gate-downloads) are checked by the server, but an image pulled with `docker pull` never goes through it. If you ship containers, run your own registry and put one small service in front of it: the token service. It checks the license with the Marquekey API and gives the customer a pull token that lasts a few minutes.

## The pieces

- **Your registry**, set to ask a token server for every pull. Registries that follow the Docker token authentication protocol do this by redirecting the client to a token endpoint, and then accept a short lived signed token that names the repositories and the `pull` action. Other registries have their own way to mint a scoped, expiring credential. Use the one of yours.
- **Your token service**, a few lines behind HTTPS. It holds an API key with the scope `licenses:read` and the signing key or credential of the registry. Neither ever leaves it.
- **Your product**, which runs at the customer, sends the license id and a secret that only an activated instance can read, and receives the token.

## Prove the instance holds a license

The license id is not a secret. A license key is, but the token service has no way to check a key. Use the metadata of the license instead, which is signed into the document the instance receives:

1. When you create the license, generate a random value and store it in its metadata, for example under `registryKey`: `PATCH /v1/licenses/{id}` with `{ "metadata": { "registryKey": "<random>" } }`. The patch replaces the whole metadata object, so send the keys you already have too. If your product defines a metadata schema, add the key to it first.
2. The instance reads it from `license.metadata`, because only an activated, verified license carries it. To rotate it, patch a new value. The instance gets it with its next refresh.

## The check in the token service

The service reads the license with your API key and decides. This function is the whole decision, with the compare done in constant time:

```ts test
import { timingSafeEqual } from "node:crypto";

type Reply = { ok: boolean; json(): Promise<unknown> };
type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<Reply>;

interface LicenseDetail {
  status: string;
  term: string;
  contractEndsAt: string | null;
  metadata: Record<string, unknown> | null;
  effective: { features: string[]; graceSeconds: number } | null;
}

export async function mayPull(
  input: { server: string; apiKey: string; licenseId: string; secret: string; feature: string; now: Date },
  request: Fetch = fetch as unknown as Fetch,
): Promise<boolean> {
  const reply = await request(`${input.server}/v1/licenses/${encodeURIComponent(input.licenseId)}`, {
    headers: { Authorization: `Bearer ${input.apiKey}` },
  });
  if (!reply.ok) {
    return false;
  }
  const license = (await reply.json()) as LicenseDetail;
  const expected = license.metadata?.registryKey;
  if (typeof expected !== "string" || expected.length === 0) {
    return false;
  }
  const given = Buffer.from(input.secret);
  const stored = Buffer.from(expected);
  if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
    return false;
  }
  if (license.status !== "active" || license.term === "trial") {
    return false;
  }
  if (license.contractEndsAt !== null) {
    const graceMs = (license.effective?.graceSeconds ?? 0) * 1000;
    if (input.now.getTime() >= new Date(license.contractEndsAt).getTime() + graceMs) {
      return false;
    }
  }
  return license.effective?.features.includes(input.feature) ?? false;
}
```

It answers `false` for a suspended or revoked license, for a trial, once the contract and its grace have ended, when the plan lacks the feature and when the secret is wrong. Pick the feature of your catalog that stands for "may pull images", and decide for yourself whether trials may pull. If you want a lapsed customer to keep pulling the versions they already own, relax the date check the same way `expired` and `publishedBefore` work in an access rule.

```ts test hidden
const day = 86_400_000;
const now = new Date("2026-11-06T00:00:00Z");
const license = (patch: Record<string, unknown>) => ({
  status: "active",
  term: "fixed",
  contractEndsAt: new Date(now.getTime() + day).toISOString(),
  metadata: { registryKey: "s3cret" },
  effective: { features: ["images"], graceSeconds: 3600 },
  ...patch,
});
const ask = (body: unknown, secret = "s3cret", at = now) =>
  mayPull(
    { server: "https://licenses.marquekey.com", apiKey: "mk_sk_test_x", licenseId: "lic_1", secret, feature: "images", now: at },
    async () => ({ ok: true, json: async () => body }),
  );
const expect = (name: string, actual: boolean, wanted: boolean) => {
  if (actual !== wanted) {
    throw new Error(`${name}: ${actual}`);
  }
};
expect("good license", await ask(license({})), true);
expect("wrong secret", await ask(license({}), "other"), false);
expect("suspended", await ask(license({ status: "suspended" })), false);
expect("trial", await ask(license({ term: "trial" })), false);
expect("missing feature", await ask(license({ effective: { features: [], graceSeconds: 0 } })), false);
expect("no secret stored", await ask(license({ metadata: null })), false);
expect("ended", await ask(license({}), "s3cret", new Date(now.getTime() + 3 * day)), false);
expect("in grace", await ask(license({}), "s3cret", new Date(now.getTime() + day + 1000)), true);
expect("perpetual", await ask(license({ term: "perpetual", contractEndsAt: null })), true);
expect(
  "server error",
  await mayPull(
    { server: "https://licenses.marquekey.com", apiKey: "k", licenseId: "lic_1", secret: "s3cret", feature: "images", now },
    async () => ({ ok: false, json: async () => ({}) }),
  ),
  false,
);
```

## Issue the token

When `mayPull` is true, mint the credential with the registry and answer the product. Keep it short:

- Scope it to the repositories of your product and the action `pull`, never `push`.
- Make it last minutes. A pull of a large image checks the token when it starts a layer, so choose a lifetime that covers your biggest pull and no more.
- Do not log the secret or the token, and rate limit the endpoint by license id.
- A refused check answers 403 and nothing else, so the endpoint does not tell an attacker which part failed.

This step depends on your registry, so this page does not show code for it.

## At the customer

```ts
const secret = (license.metadata as Record<string, unknown> | null)?.registryKey;
const reply = await fetch("https://registry-auth.marquekey.com/token", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ licenseId: license.details?.licenseId, secret }),
});
```

Use the token as the credential of `docker pull` or of your updater. When it expires, ask again. If the license is suspended or ends, the next request is refused and no new pull starts. A pull already running finishes.

## Limits of this recipe

- The metadata secret is as private as the machine of the customer. A customer who shares it shares pulls until you rotate it, which is why the token is short and the endpoint is rate limited. A pull is not tied to one instance.
- Marquekey does not log registry pulls. Log them in your service.
- For installers and update files, prefer the built in download routes: the access rule, the signed manifest and the integrity check come with them.

## Next

- [Gate downloads behind a license](/downloads/gate-downloads)
- [Auto-update with a signed manifest](/downloads/auto-update)
- [API introduction](/api/introduction)
