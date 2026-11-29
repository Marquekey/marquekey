---
title: Store and portal URL contract
description: The stable URLs of the store and the portal that your product can build without calling the API.
---

Your product can send customers to the store and the portal by building URLs itself. These paths are a stable contract: changing one is a breaking change and the old path keeps redirecting.

## Base URLs

`storeUrl` and `portalUrl` are the verified domains of your brand. Without a domain of your own they are:

- `{MARQUEKEY_PUBLIC_URL}/s/{vendorSlug}` for the store and `{MARQUEKEY_PUBLIC_URL}/p/{vendorSlug}` for the portal.
- In Marquekey Cloud, `https://{vendorSlug}.marquekey.io/store` and `/portal`.

When the store and the portal share a host, the portal is served under `/portal`. See [Domains and TLS](/selling/domains-and-tls).

## Store URLs

| Purpose | URL |
|---|---|
| See the plans | `{storeUrl}/{slug}` |
| Buy for an instance | `{storeUrl}/{slug}/buy?instance={id}&plan={planSlug}&feature={key}` |
| Trial from the product | `{storeUrl}/{slug}/trial#id={trq_id}` |
| Payment link | `{storeUrl}/pay/{token}` |

All the query parameters of `buy` are optional. `instance` is the instance id the product shows on its license screen. The trial link carries only a short request id, in the fragment, so it never reaches a server log. The signed request itself is stored by the server when the product asks for the link, and the whole URL stays under 2,083 characters. In test mode the link is `{host}/test/{slug}/trial#id={trq_id}`.

## Portal URLs

| Purpose | URL |
|---|---|
| Manage a license | `{portalUrl}/{slug}/licenses/{licenseId}` |
| Activate by link | `{portalUrl}/a/{code}` |
| Offline activation | `{portalUrl}/{slug}/offline` |

## Test mode

Add `/test` right after the host to use the same page in test mode: `{host}/test/{slug}/buy`. Test pages show a fixed banner, use the test Stripe connection and a separate session. See [Test and live mode](/guides/test-and-live).

## Ask the server instead

`GET /v1/public/links?product={slug}&mode={test|live}` returns the URLs that are available right now. A link is `null` when its switch is off, for example `storeUrl` while the store is off or `trialUrl` while trials are off. It needs no key, so a product can call it to decide which buttons to show. Without `product` it answers for the only product of the host, or fails with `product_required`.

## Next

- [Sale modes and switches](/selling/sale-modes)
- [Activation by link](/selling/activation-links)
