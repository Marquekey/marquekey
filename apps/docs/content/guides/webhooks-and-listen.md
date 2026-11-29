---
title: Webhooks and listen
description: Receive events on your machine in test mode with marquekey listen and verify their signature.
---

The server sends events (`license.*`, `activation.*` and more) to your webhooks. While you build, `marquekey listen` delivers the test mode events to a local port, with no tunnel and no public URL.

## Listen

```bash
marquekey listen --forward-to http://localhost:3000/webhooks/marquekey --events license.*,activation.*
```

- It works in test mode only. With a live credential it fails with `listen_test_only`.
- `--forward-to` accepts `localhost`, `127.0.0.1` or `::1`. Your server never connects to your machine: the CLI opens the stream and makes the request itself.
- The signing secret (`mk_whsec_...`) is stable for your credential, so your app is configured once. `--rotate-secret` makes a new one.
- The stream reconnects on its own and re-sends what you did not confirm. `Ctrl-C` ends the session.
- The deliveries show in the webhooks screen of the dashboard, marked as CLI deliveries.

## Trigger a sample

```bash
marquekey trigger license.created
```

It sends a synthetic event with an example payload to the open sessions, without changing any data.

## Verify the signature

Each request carries `Marquekey-Signature`, `Marquekey-Event` and `Marquekey-Delivery`. Verify the signature with the secret that `listen` prints when it starts before you trust the body, exactly as you will for a production webhook. The test mode events use the same body and headers as the ones your production endpoint receives, so what works here works there.
