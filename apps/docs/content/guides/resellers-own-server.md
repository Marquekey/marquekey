---
title: Resellers with their own server
description: How a reseller runs its own Marquekey, imports your product, gets a certificate from your root and keeps it renewed.
---

A reseller with its own server installs Marquekey and sells your product from there: its plans, customers, store and emails live on its server, and you never see its customers. Its documents verify with the root your product already ships, so the same build works for your customers and for theirs.

## Set it up

Creating resellers and signing their certificates needs the capability `resellers.issuers` in the license of your server. The reseller imports your package on any edition.

1. Create the reseller with the topology `server` and its ceiling. The response shows its exchange token once. Only the owner regenerates it, with `POST /v1/resellers/{id}/exchange-token`, which asks you to confirm it is you and invalidates the previous one.
2. Download the product package with `GET /v1/products/{id}/package`, in the mode the reseller sells. It holds the product id, the catalog, the public keys of the root and the revocation list, and no secrets.
3. The reseller imports it with `POST /v1/products/import-package`, in that same mode. This needs no Enterprise license on its server. The product keeps your id, signs in chain mode and its catalog is read-only.
4. The reseller creates its issuer with `POST /v1/products/{id}/modes/{mode}/issuers/rotate` and sends you the `request` of the response.
5. Upload it with `POST /v1/resellers/{id}/csr`. In simple mode the server signs it with your root. In chain mode, sign it in `marquekey-root` and install it with `POST /v1/resellers/{id}/issuers/{kid}/certificate`.
6. The reseller stores your server address and the exchange token with `PUT /v1/products/{id}/reseller-exchange`. Its server then brings the certificate by itself once a day, or at once with `POST /v1/products/{id}/reseller-exchange/sync`.

Without a connection between the two servers, download the certificate with `GET /v1/resellers/{id}/certificate` and the reseller installs it with `POST /v1/issuers/{kid}/certificate`.

## Sell it as a plan

Instead of creating each reseller by hand, sell the right to resell: a plan with `kind` `reseller` and `metadata.reseller.topology` set to `tenant` or `server`. Its features, limits, activations and document life become the ceiling of the certificate. Publish it in the store, or assign it with `POST /v1/resellers` and `planId`.

- With `tenant`, the certificate is signed at once and the buyer gets an invitation as `reseller_admin`.
- With `server`, the buyer gets the exchange token by email. The token only reads the certificate. The buyer uploads the request of its server from the portal, under Resale, or you upload it with `POST /v1/resellers/{id}/csr`. In simple mode the certificate is signed at once; in chain mode it stays `pending_certificate` until you sign it in `marquekey-root` and install it.

Each paid invoice extends the certificate. With `POST /v1/resellers/{id}/plan` you move a reseller to another plan: it gets a certificate with the new ceiling and, if it goes down, its licenses are limited at their next document, none is revoked. When the subscription ends the reseller ends: it issues no new licenses and nothing is revoked for not paying. A reseller with its own server keeps working until `exp + grace` of its last certificate; the portal shows that date before it cancels.

## Updates

A new package updates the catalog, the root keys and the revocation list on the reseller server. Every update of the catalog goes through you: the reseller cannot edit it. A package older than the imported one answers `package_outdated`. A feature you archive stays archived even if a plan of the reseller still uses it.

The exchange brings renewed certificates. In simple mode your server renews them before they expire. In chain mode you get the warning `reseller.certificate_expiring`, and the reseller asks for a new one with `POST /v1/issuers/{kid}/renew`, whose `request` you upload and sign again. A suspended or ended reseller gets no renewals and no new certificate, from the portal or from `/csr` (`reseller_inactive`): its licenses live until the certificate and its grace end. Resume a suspended one first to certify it again; an ended one is never renewed nor certified again, not even by hand.

## Emission reports

Each month the server of the reseller signs a report with its own issuer: licenses, activations, plans, highest usage and trials, without customer data. It needs the exchange, because the report carries the id you gave the reseller, and it answers `GET /v1/reports/emission/signed?period=2026-10&productId=<id>` to an API key with the scope `resellers:read`. This works on any edition of the reseller server.

To receive the reports you need the capability `resellers.reports`. The reseller can send you the bundle, and you upload it with `POST /v1/resellers/{id}/emission-reports`. Or save the address of its server and that API key once with `PUT /v1/resellers/{id}/report-pull`, and bring each month with `POST /v1/resellers/{id}/emission-reports/pull`. The key is stored encrypted and never comes back.

Your server checks the root, the certificate, the reseller and the issuer, and that the month was closed when it was signed. A report that fails stays listed as rejected with its code, and the answer is `emission_report_invalid`. A new valid report of the same month replaces the previous one, which stays in the history. If the report is missing on the day `resellers.reportDueDay`, the owner is told. `GET /v1/resellers/{id}/emission-reports/export` gives the valid reports as CSV.

## Activation with your build

Your customers and the customers of the reseller run the same build. The key arrives by email from the reseller together with the address of its server. The customer saves that address in the license screen of `@marquekey/sdk/ui`, under **License server**, before pasting the key. Or the product reads it from its own configuration file and calls `setServer`:

```ts
const license = await Marquekey.load({ product, publicKey });
await license.setServer("https://licenses.partner.marquekey.com");
await license.activate(key);
```

From the first document on, refresh, links, `upgradeUrl` and `portalUrl` come from the `src` of the document, which is the server of the reseller. The customer never sees your host. Before the first document there is no `src`, so the license screen reads `GET /v1/public/links?product=<id>&mode=<mode>` from the address saved with `setServer`, or from the `server` of the configuration when none was saved. The `upgradeUrl` of the configuration is the last resort, used only when those links bring no address.

## How far a revocation reaches

Revoking the issuer of a reseller with its own server does not reach its instances by itself, because they talk only to its server. They learn about it in three ways:

- from your server, if your product configures `server` with your host: they read your revocation list from there;
- from the server of the reseller, after it imports a new package, which also stops its active issuer;
- from a release of your product that lists it in `revokedIssuers`.

An instance that gets none of these keeps working until the certificate expires and its grace ends. The revoke response gives that moment in `reachUntil`. To shorten it, configure `server` with your host and give these resellers short certificates with the setting `resellers.certificateDefaultDays`.
