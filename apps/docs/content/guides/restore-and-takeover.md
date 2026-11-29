---
title: Restore and takeover
description: What happens when an instance is restored from a backup or copied, and how the customer recovers the license.
---

Every activation belongs to one instance, with an `epoch`. When a backup of an instance is restored, the restored copy and the original can both believe they own the license. The epoch decides who wins.

## The flow

1. After a restore, your app calls `license.markRestored()`. The `epoch` goes up and the state becomes `paused`: features keep working as in grace, but the document is never extended.
2. The next refresh answers that another copy is active. The SDK reports `takeover_required`.
3. The customer confirms in the [license screen](/quickstarts/hono#the-license-screen), or your code calls `license.confirmTakeover()`. The restored copy becomes `valid`.
4. The old copy receives `revoked` with the reason `superseded` on its next refresh, without grace. It can take the license back with `confirmTakeover()` too.

## Limits

Takeovers are limited per activation (each instance) in a sliding window of 24 hours (the setting `activations.takeoverMaxPer24h`, 3 by default). Past it the API answers 429 `takeover_rate_limited` with `retryAfter`, which stops two copies from fighting. Each takeover emits the event `activation.takeover` and emails the contacts and admins of the vendor.

## Without a network

An air-gapped machine asks for the takeover in its offline request. See [Offline and air-gapped](/guides/offline-and-air-gapped).

## What it does not cover

An exact clone made silently, with the same key and the same epoch, refreshes like the original: the protocol cannot tell them apart. The epoch detects the restores that announce themselves.
