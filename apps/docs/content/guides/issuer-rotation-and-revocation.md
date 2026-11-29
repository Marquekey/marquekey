---
title: Issuer rotation and revocation
description: Rotate or revoke the issuer key that signs licenses and how apps in the field find out.
---

The issuer key signs the licenses of a product. Rotate it on a schedule or when you suspect it leaked.

## Renew and rotate

- **Renew** signs a new certificate for the same issuer key. In simple mode it happens by itself.
- **Rotate** creates a new issuer key. New licenses use the new key; licenses already signed keep verifying until they expire, because the old certificate is still valid.

## Revoke an issuer

Revoking marks an issuer key as untrusted with `POST /v1/issuers/{kid}/revoke`, from a signed-in owner session with reauthentication. A document signed by a revoked issuer is rejected with `revoked_issuer`; the license moves to `expired` with the reason `issuer_revoked`. Licenses of the revoked issuer are re-signed with the active issuer on the next refresh, so customers that are online do not notice. What publishes the revocation depends on the mode of the product (see [Simple mode and chain mode](/guides/simple-mode-and-chain)).

### Simple mode

The server holds the root, so it does everything in one step: revoking the active issuer certifies a new one in its place, and the server signs a revocation list with the root. Every instance that refreshes receives it. The response carries the `seq` of the list and `revocationPending: false`.

### Chain mode

The root lives in `marquekey-root`, so the server cannot sign the list. The revocation reaches no instance until you upload a list signed offline:

1. If the issuer you revoke is the active one, rotate first: `POST /v1/products/{id}/modes/{mode}/issuers/rotate` returns the `request` of a new issuer. Sign it in `marquekey-root` and install the certificate with `POST /v1/issuers/{kid}/certificate`. Revoking the active issuer before that fails with `certificate_missing`.
2. Revoke the issuer. The response carries `seq: null` and `revocationPending: true`: the server stopped signing with it, but instances still trust it.
3. In `marquekey-root`, open **Revoke issuers**, pick the issuer and sign the revocation list.
4. Upload the list from the issuer page of the dashboard (**Upload the revocation list**) or with `POST /v1/products/{id}/modes/{mode}/revocations`. From then on every instance that refreshes receives it.

## Instances that never connect

An air-gapped or isolated instance only knows what it received through its `server`, a bundle or the static list in the app. Ship the revocation in the next release of your app, or hand the customer a new bundle. The real limit of a forged license is the expiry of the stolen certificate, which is why certificates last 365 days by default.

## Several roots

Products on the enterprise edition can have more than one active root to rotate the root itself without a cut. Pass the full list to `load`, together with the version of the build:

```ts
publicKey: ["mk_pub_live_...", "mk_pub_live_..."],
version: "2.0.0",
```

A release that carries the whole list keeps verifying during the rotation. The `version` option (`Version` in Go) travels with every activation, refresh and heartbeat: the server counts with it how many instances already run a build that knows the new root, and hands a build at or above the minimum version of the new root the certificate of that root. A build that reports no version keeps getting the certificate of the old root, and once the old root is retired it can no longer activate.
