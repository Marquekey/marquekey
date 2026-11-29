---
title: Sale modes and switches
description: Self-service, sales-led and hybrid presets, what each switch needs, payment links and the Go live checklist.
---

Marquekey sells nothing until you turn something on. With every switch off it is just the license server and the API.

## Switches

| Switch | Needs to turn on | When turned off |
|---|---|---|
| Client Store | A published plan with a price | The store shows a closed page with your brand. `storeUrl` and `buyUrl` become `null`. Subscriptions keep renewing |
| Checkout | A Stripe connection in the mode | Plans show Contact sales and prepaid changes in the portal ask to contact you |
| Trials | A trial plan | New requests fail with `trials_disabled`. Running trials continue |
| Client Portal | Nothing | `portal_disabled`. The dashboard can do everything the portal does |
| Offline in the portal | Portal on | The offline page disappears |
| Contact sales | An email, a chat integration or the `sales.contact_requested` webhook | The button disappears |
| Payment links | A Stripe connection in the mode | New links fail with `payment_links_disabled`. Open links show a message |
| Downloads in the portal | Nothing (it only shows while the portal is on) | The downloads page disappears (`portalDownloadsEnabled`) |

Turning on checkout while an external payment provider has an active mapping for the product answers 409 `provider_checkout_active`; in a preset the switch comes back under `skipped`.

A reseller of type tenant with `resellers.issuers` charges Stripe Checkout with its own Stripe connection.

Turning a switch off never deletes data or changes issued licenses. A payment that arrives for an open checkout is still fulfilled.

## Presets

A sale mode applies a set of switches at once:

| Mode | Turns on | Turns off |
|---|---|---|
| `self_service` | Store, checkout, trials, portal | Nothing |
| `sales_led` | Portal, payment links, Contact sales | Store, checkout, trials |
| `hybrid` | Store, checkout, trials, portal, Contact sales | Nothing |

```http
POST /v1/products/{id}/sale-mode
{ "saleMode": "hybrid", "confirmStripeEmails": true }
```

The answer lists the switches that could not be turned on, under `skipped`, and what they need, for example checkout without Stripe or, in live mode, `confirmStripeEmails`. After that every switch is changed on its own with `PATCH /v1/store-settings/{productId}` and the mode stays as a label. Changing the mode never touches licenses, subscriptions or trials.

## Self-service

The customer opens the store, picks a plan, pays with Stripe Checkout and receives the key by email. Checkout needs [Stripe](/selling/stripe), prices and at least one published plan. The portal lets the customer renew, change plan, manage billing and deactivate lost instances.

## Sales-led

You issue licenses from the dashboard or the API, and create payment links when you want to be paid with Stripe: a quote with a customer, a plan and optionally a negotiated price. The customer opens `{storeUrl}/pay/{token}`, signs in as the recipient and pays. The URL appears once. Links work with the store and the portal off. A second payment on the same link is refunded and its subscription canceled. Customers reach you with Contact sales.

## Hybrid

The store shows the published plans. A plan marked contact sales only shows its content with a Contact sales button instead of Buy.

## Test mode first

Store and portal also run in test mode under `/test`, with Stripe test cards and a banner that no brand can hide. Test everything there before going live.

## Go live

Checkout, payment links and trials in live mode need:

- The product has gone live.
- For checkout and payment links, an active live Stripe connection and the manual confirmation of Stripe emails and retries: send `"confirmStripeEmails": true` with the `PATCH` or the preset. Without it the `PATCH` answers 409 `live_not_ready` and the preset leaves the switch in `skipped`. In test mode, a missing Stripe connection answers `store_not_configured`.

Otherwise the answer is `live_not_ready` with the list of what is missing. `GET /v1/products/{id}/modes/live/go-live` returns the checklist. Always required: the live root, a live plan and `sale_channel` (the product is sold through assisted sales, or the store or Contact sales is on in live mode). Required only with a condition: `store_price` when the store is on, `brand_logo` when the store or the portal is on, `brand_domain` when the store or the portal is on and the brand has domains (all must be verified), and `meters_priced` when `usage.metering` is enabled and a meter has no price. The backup of the live root is advised, not required. The dashboard shows the same list on the product.

## Not available yet

- For resellers, checkout of external payment providers and payment links stay closed.
- Turning off payment links does not expire the open checkout sessions yet.

## Next

- [Connect Stripe](/selling/stripe)
- [Domains and TLS](/selling/domains-and-tls)
- [Trials from your product](/selling/trials)
