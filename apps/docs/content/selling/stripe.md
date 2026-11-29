---
title: Connect Stripe
description: Connect a Stripe account with a restricted key, what the key needs and what happens when you disconnect.
---

Checkout, payment links and subscriptions need a Stripe connection for the mode. Test mode uses a test account key and live mode a live one, and they never mix.

## Connect with a restricted key

1. In Stripe, create a restricted key in the same mode. Test keys start with `rk_test_` and live keys with `rk_live_`. A full secret key (`sk_`) is accepted with a warning.
2. In the dashboard, open Sales, then Stripe, and paste the key. Only an owner can connect Stripe, and the dashboard asks for a signed-in session.
3. Marquekey reads the account, checks that the key is of the same mode (otherwise `mode_mismatch`) and tests every permission at once. If any is missing the answer is `stripe_permissions_missing` with the list.

On success Marquekey creates the webhook endpoint in your account and a Billing Portal configuration. The key and the signing secret are stored encrypted and are never shown again.

## Permissions

Write access:

- Checkout Sessions, Customers, Products, Prices, Subscriptions
- Invoices and Invoice Items
- Refunds, used to refund the second payment of a payment link
- Billing Portal configurations
- Webhook Endpoints

Read access:

- Charges, PaymentIntents, Disputes and Invoice Payments

## What Marquekey creates

- A webhook endpoint at `/v1/stripe/webhook/{connectionId}`, subscribed to checkout sessions, invoices, subscriptions, refunds and disputes. Events are verified with the signing secret and a five minute tolerance, and an event of the other mode is discarded.
- A Billing Portal configuration that lets customers cancel at the end of the period, resume, update the payment method and see invoices. It has no plan or quantity changes: those go through Marquekey so the license always matches the subscription.

If the public URL of your server changes, use Reconnect to recreate the endpoint.

## Settings you confirm by hand

Failed payment emails and Smart Retries are Stripe dashboard settings that no API can change. Before you turn on checkout or payment links in live mode, Marquekey asks you to confirm that you configured them: send `"confirmStripeEmails": true` in the `PATCH /v1/store-settings/{productId}` or `POST /v1/products/{id}/sale-mode` call that turns them on. In live mode, without it the `PATCH` answers 409 `live_not_ready` with `stripe_emails_confirmation` in the missing list, and the preset answers 200 with the switch under `skipped`. In test mode a missing Stripe connection answers `store_not_configured`.

## Several accounts

A vendor can connect several accounts and assign one per product and mode. A new connection is assigned by itself to the products of its mode that have none.

## Reconnect and disconnect

- Reconnect with a new key requires the same Stripe account. It updates the same connection, recreates the endpoint and syncs the live subscriptions.
- Disconnect fails with `stripe_in_use` while subscriptions are live on the connection. With the force option and the account id typed in, Marquekey first sets every live subscription to cancel at the end of the period and then removes the endpoint. Licenses stay valid until their contract ends and the dashboard marks them as not synced.
- Disconnecting never deletes the connection row, and it turns off checkout and payment links.
- If Stripe revokes the key, the connection becomes `revoked`, checkout and payment links turn off and the owner is notified.

## Not available yet

Stripe Connect (OAuth) is only offered on a server whose operator loaded a Connect client id. Test it with the restricted key flow first.

## Next

- [Sale modes and switches](/selling/sale-modes)
- [Domains and TLS](/selling/domains-and-tls)
