---
title: Grace and server outages
description: What your customers see when your license server is unreachable, and how the grace period protects them.
---

A license is verified on the customer machine, so an outage on your side does not stop a running app.

## States

| State | Meaning |
|---|---|
| `valid` | The document is in force. |
| `grace` | The document expired, the server could not renew it, and the grace period is still running. Features keep working. |
| `expired` | The grace period ended, the issuer was revoked or expired, or the clock went back too far. |
| `unlicensed` | There is no usable document, or the server revoked the license. |
| `paused` | The instance was restored from a backup and waits for a takeover. It behaves like `grace`. |

## What the SDK does

- It refreshes the document in the background before it expires. If the server is down, the stored document stays valid and the SDK reports `network_error` or `server_error` with the date until which it is still usable. Nothing needs to be done.
- When the document expires and the server is still down, the license moves to `grace` instead of stopping. The guards of the [Hono, Express and Go helpers](/quickstarts/hono) let requests through and add the header `Marquekey-License-State: grace`, so you can show a notice.
- The server also answers its status: `suspended`, `ended` and `revoked` are not errors, they are reasons shown to your customer with your support link.

## Test it locally

```bash
marquekey dev --server-down
marquekey dev --state grace
marquekey dev --clock-skew 600
```

`--server-down` answers 503 so you can watch the app keep working. `--state grace` signs a document that already expired inside its grace period.

## What to show

Read `license.state`, `license.serverStatus` and the grace date, or let the [license screen](/quickstarts/hono#the-license-screen) show them. Treat `grace` as a warning, not as a block.
