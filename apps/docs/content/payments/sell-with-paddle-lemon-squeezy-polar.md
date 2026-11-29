---
title: Sell with Paddle, Lemon Squeezy or Polar
description: Connect Paddle, Lemon Squeezy or Polar, map their products to your plans and let Marquekey issue the license of each purchase.
---

A merchant of record (MoR) collects the payment, handles tax and pays you out. Marquekey takes the purchase from there and issues the license, so the customer gets a Marquekey key and the same activation, portal and renewals as with Stripe.

## What you need

- The capability `store.providers` in the license of your Marquekey server. Without it, connecting, updating, testing and disconnecting a provider and creating, changing or deleting a mapping answer `feature_not_licensed`. Reading, the events, Retry and Sync now keep working, so purchases already mapped keep being applied.
- An owner with a signed-in session to connect, update, test and disconnect (permission `providers:manage`). API keys cannot do it.
- For mappings, the events, Retry and Sync now: a member with `products:manage`, or an API key with the scope `products:write` (`products:read` to read).

## What you need from each provider

The three adapters are built against the public API documentation of each provider. Connect the sandbox of the provider to the test mode of your product and its production account to the live mode; a mismatch answers `provider_mode_mismatch`. The server needs a public `https` address so the provider can reach `POST /v1/providers/{id}/webhook`.

| Provider | Kind | Credential | Webhook | What a mapping points to |
|---|---|---|---|---|
| Paddle Billing | `paddle` | An API key of the sandbox or the live account (`pdl_sdbx_` or `pdl_live_`) with read access to transactions, subscriptions, customers, adjustments, prices and products, and write access to notification settings and customer portal sessions | Created by the server; header `Paddle-Signature` | A price of Paddle |
| Lemon Squeezy | `lemonsqueezy` | An API key created in test mode for the test mode and in live mode for the live mode | Created by the server, one per store of the key, with a secret it generates; header `X-Signature` | A variant of Lemon Squeezy |
| Polar | `polar` | An organization access token of sandbox.polar.sh for the test mode or of polar.sh for the live mode, with the scopes `organizations:read`, `products:read`, `orders:read`, `subscriptions:read`, `subscriptions:write`, `webhooks:write`, `customer_sessions:write` and `disputes:read` | Created by the server (Standard Webhooks) | A product of Polar |

Connect with `POST /v1/providers` and the `kind` and `apiKey`. Leave out `webhookSecret` and the server registers the webhook in the provider and keeps its secret; disconnecting deletes that webhook. Pass `webhookSecret` only if you created the webhook yourself. The API key and the webhook secret are write only: they are stored encrypted and never returned.

## Map the products of the provider to your plans

Read the catalog of the provider with `GET /v1/providers/{id}/catalog` and create one mapping per price, variant or product that issues licenses with `POST /v1/providers/{id}/mappings`: `productId`, `externalRef` (the id of the provider), `planId`, `instances` per unit bought (optional), `interval` or `perpetual`, and optionally `checkoutUrl`. The quantity bought multiplies `instances`. A purchase of something without a mapping stays `unmapped` in `GET /v1/providers/{id}/events` until you map it and press Retry.

With `checkoutUrl` and Stripe checkout off, the store shows "Buy" with that URL. When the buyer is renewing an existing license or comes with an `instance`, `POST /v1/store/{slug}/provider-checkout` adds a signed token to the URL so the payment lands on that license:

| Provider | `checkoutUrl` | How the token travels |
|---|---|---|
| Paddle | A page of yours that opens Paddle.js; the hosted checkout of Paddle does not take custom data from the URL | Query parameter `mk`; your page passes it as `customData: { mk }` |
| Lemon Squeezy | The checkout link of the variant | Query parameter `checkout[custom][mk]`, forwarded by Lemon Squeezy as custom data of the order and the subscription |
| Polar | A checkout link of the product | Query parameter `reference_id`, copied by Polar to the metadata of the order and the subscription |

Without a valid token the purchase creates a new license and never touches an existing one.

## What each provider changes

- **Paddle:** a refund applies when Paddle approves the adjustment, never while it is pending approval.
- **Lemon Squeezy:** the token is only in the webhooks, not in the API, so if every webhook of a purchase is lost the daily sweep issues it as a new license. Lemon Squeezy shows no disputes through its API: a chargeback is only seen when it ends in a refund.
- **Polar:** disputes are read through the API when a purchase is read or swept; without the scope `disputes:read` they are not seen. The server pins the Polar API version `2026-10`, also on the webhook it creates.

## Test purchase

1. Connect the sandbox account in test mode and map a monthly and a one-time product.
2. Buy with the test card of the provider. The license is issued with `channel` `provider` and the key email is sent with your brand.
3. Check `GET /v1/providers/{id}/events`: the events of the purchase are `applied`, with the amount on the payment.
4. Refund the one-time purchase in the provider: the license is suspended. A refund of a subscription only records and warns.
5. Press Sync now (`POST /v1/providers/{id}/sync`) to apply anything a lost webhook left behind.

## Turn off the keys of the merchant of record

The license key is always the one Marquekey issues. If the provider can also generate or deliver its own license keys for a product, turn that feature off for every product you sell this way, so the customer receives one key and it is the one that activates. Also remove any fulfillment step of the provider that emails keys or downloads. The names of these settings belong to each provider and change, so check the dashboard of the provider for the products you use.

## Routes

These routes require the team of the vendor (a reseller credential gets 403):

| Route | Use |
|---|---|
| `GET /v1/providers`, `GET /v1/providers/{id}` | List and read the connections of the current mode |
| `POST /v1/providers`, `PATCH`, `DELETE /v1/providers/{id}` | Connect, update and disconnect |
| `POST /v1/providers/{id}/test` | Read the account and check that its environment matches the mode |
| `GET /v1/providers/{id}/catalog` | Read the products and prices of the provider for a mapping |
| `GET`, `POST /v1/providers/{id}/mappings`, `PATCH`, `DELETE /v1/providers/{id}/mappings/{mappingId}` | Map a product or price of the provider to a plan |
| `GET /v1/providers/{id}/events` and `POST /v1/providers/{id}/events/{eventId}/retry` | History and retry of a purchase that could not be applied |
| `POST /v1/providers/{id}/sync` | Sync now: read recent purchases by API and apply what a lost webhook left behind |

Stripe checkout and a payment source cannot sell the same product in the same mode: mapping answers `stripe_checkout_active` while Stripe checkout is on.

## Next

- [Connect Stripe](/selling/stripe)
- [Sale modes and switches](/selling/sale-modes)
- [API introduction](/api/introduction)
