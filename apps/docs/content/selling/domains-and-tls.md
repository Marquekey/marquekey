---
title: Domains and TLS
description: Serve the store and the portal from your own domain, verify it with DNS and how certificates are issued.
---

A verified domain makes the store and the portal look like part of your product. Until a domain is verified, the default URLs of the [URL contract](/selling/url-contract) are used.

## Add a domain

In the dashboard open Brand, then Store and portal domains, or call the API:

```http
POST /v1/brands/{brandId}/domains
{ "host": "store.marquekey.com", "purpose": "store" }
```

`purpose` is `store`, `portal` or `email`. There is one domain per purpose and brand, and a host can belong to only one vendor.

The answer holds two DNS records:

- A TXT record at `_marquekey.{host}` with a token.
- A CNAME from the host to your Marquekey server.

Create both at your DNS provider. Marquekey checks on request (`POST /v1/brand-domains/{id}/check`, or the Check now button) and again every `domains.recheckHours` (24 hours by default, from 1 to 168) while the domain is pending.

## Statuses

- Pending: waiting for the records. A pending domain is deleted after the pending window (7 days by default).
- Verified: it serves the store or the portal.
- Failing: the TXT record disappeared. The domain keeps serving during a grace period (7 days by default) and the owner is notified.
- Failed: the grace ended. The store goes back to the default URL.

An unverified host never serves a store or a portal and answers `domain_not_verified`. If the TXT comes back while the domain is failing, it becomes verified again.

## One host or two

If the brand has a `store` domain and no `portal` domain, the same host serves the portal under `/portal`. You can also use two hosts. Cookies are per host and the API is on the same origin, so no third party cookies are needed.

## TLS

On a server installed with the installer, Caddy issues certificates on demand. Before issuing one it asks `/v1/internal/tls-allowed`, which answers yes only for verified brand domains and product hosts, so nobody can make your server request certificates for hosts you do not own. The hosts you declared at install time are accepted without a TXT record.

The Caddy of the installer offers the hybrid post-quantum key exchange `X25519MLKEM768` first and keeps `X25519` and `secp256r1`, so modern clients protect today's traffic against a later quantum computer and older ones still connect. The certificates themselves are issued by Let's Encrypt with ECDSA P-384 keys, which are not post-quantum yet; see [Post-quantum cryptography](/security/post-quantum).

Without Caddy, TLS is terminated by your own proxy and the dashboard says so. The proxy must forward the original host.

## Email domains

The `email` purpose does not serve pages. It is the domain of your sender address. See [Email templates](/selling/email-templates) for SPF, DKIM and DMARC.

## Go live

When the store or the portal is on in live mode and the default brand has domains, the Go live checklist asks for them to be verified (a failing domain still counts). See [Sale modes and switches](/selling/sale-modes).

## Not available yet

The certificate flow with Caddy has been checked by configuration only, not against a live ACME server in the automated tests.
