---
title: Sales, payments and explanations
description: What an agent can do with payment links, orders, subscriptions, trials, reports and artifacts, and how it explains a payment or a webhook delivery.
---

These tools follow the same rules as the rest of the MCP server: reads change nothing, writes show a preview and run after you confirm, writes in live mode need `--allow-live` and a person, and text written by customers comes inside an `{"untrusted": ...}` object. See [Confirmations](/mcp/confirmations).

## Payment links

- `list_payment_links` lists the links of a customer or product by status.
- `create_payment_link` creates a link for a customer, a plan, a term and the amount you give in the smallest unit of the currency. The preview shows the amount and the currency. The link is emailed to the contact of the customer (`contactEmail` picks another contact) and is never returned to the agent, because anyone who holds it can pay it. With `sendEmail: false` nobody gets an email and the agent does not see the link either, so nobody can pay it until you resend it from the dashboard, which makes a new link.
- `cancel_payment_link` closes an open link. A canceled link cannot be reopened.

## Orders and subscriptions

- `search_orders` lists the orders of Stripe or of a payment provider by status, customer or license. Purchases from providers are orders too.
- `get_order` shows one order with its status, its mismatch reason and whether it can be retried.
- `get_subscription` shows the subscription of a license or one by id, with the period end and the last payment error.

## Trials

- `extend_trial` adds seconds to a trial, like the sales extension of the dashboard.
- `move_trial_to_sales` converts a trial into a license of a plan.

## Reports

`get_report` reads the emission, estimated revenue or trials report of a product. The usage of one license is in `get_usage`.

## Artifacts

- `list_artifacts` lists the downloads of a product by channel, slug or status.
- `publish_artifact` publishes a draft. It needs the `distribution.artifacts` capability.
- `yank_artifact` withdraws a published artifact. It needs the `distribution.artifacts` capability. It cannot be undone, so it needs a client with elicitation and you type the artifact id to confirm. Without elicitation the server returns the CLI command for you to run.

A tool that needs a capability your license does not include answers `feature_not_licensed` with the `upgradeUrl` to get it.

## Explain a payment

`explain_payment` takes an order, a license or the email of a customer and reads orders, subscription, payment links and events. It answers with a probable cause, structured evidence and the next step:

| Cause | Meaning |
|---|---|
| `order_mismatch` | The customer paid but the charge did not match the terms. If it can be retried, the next step is `orders.retry`. |
| `order_failed` | The order failed before a license was issued. |
| `payment_failed` | A payment of the subscription failed. The license keeps working while the payment is retried, until its contract ends. |
| `subscription_not_synced` | The subscription was not read from its source. The next step is `subscriptions.sync`. |
| `payment_pending` | The order waits for the payment. |
| `payment_refunded` | The payment was refunded. |
| `payment_link_open` | A link is open and unpaid. |
| `no_problem_found` | Nothing shows a payment problem. |

Error text that comes from Stripe or from a provider is returned as untrusted data.

## Explain a webhook delivery

`explain_webhook_delivery` takes a webhook, a delivery or both. With only a webhook it explains the latest delivery that did not arrive. It returns the attempts, the last response code and a probable cause: `address_not_allowed` when the target resolves to an address Marquekey does not call, `unreachable` for a timeout or a failed connection, `signature_rejected` when the target answers 400, 401 or 403, `endpoint_not_found` for a 404, `target_error` for a 5xx, and the other failures of the delivery. The next step includes retrying the delivery with `webhooks.retryDelivery`.
