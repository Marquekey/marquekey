---
title: Offline and air-gapped
description: What keeps working without a network, how activation works with files and how grace covers a server outage.
---

A signed license is verified on the customer machine with the public key of your product. No network is needed to verify.

## What needs the server

- The first activation.
- Refreshing the document before it expires.
- Reporting usage in the heartbeat.

## Grace

Each document, except a floating lease, carries a grace period. If the server is unreachable when the document expires, the license moves to `grace` instead of stopping, so an outage on your side does not stop your customers.

## Air-gapped machines

When a machine can never reach the server, the SDK produces a request as a file, as text or as a QR code. Someone with network access answers it and brings back the answer file. The same flow refreshes and deactivates.

## Clock safety

The SDK keeps the highest clock it has seen. If the clock moves back more than the allowed window it reports `clock_rollback` until the clock is right again.
