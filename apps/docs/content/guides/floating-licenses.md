---
title: Floating licenses
description: Sell a pool of seats that any machine can take while it runs, renew it with leases and borrow a seat for a machine that leaves the network.
---

A floating license limits how many instances run at the same time, not which machines run. Any machine can activate, and each running instance holds a seat of the pool with a short lease. When the app closes or stops renewing, the seat goes back to the pool.

Floating plans need an Enterprise license with `licenses.floating`. If the license ends, floating licenses that already exist keep checking out, renewing and releasing seats, and you can still cut a lease. Creating a floating plan, changing a plan to floating or issuing a new license on a floating plan answers `feature_not_licensed`.

## Create a floating plan

Create the plan with `POST /v1/plans` and `licensingModel` set to `floating`. `maxActivations` is the size of the pool: the number of instances that can run at once. The machines that activate have no limit of their own beyond the ceiling of the certificate of the issuer. Your Marquekey license can also cap how many floating licenses you have (`floating.licenses`); one more answers `marquekey_limit_reached`.

## How a seat is taken

1. `activate` registers the machine and takes a seat in the same step. With the pool full it fails with `pool_exhausted` (409). The response of the server carries `portalUrl` and `upgradeUrl`, and the license screen tells the user where to get more seats.
2. The server signs a document that lives as long as the lease, `floating.leaseSeconds` (3600 seconds by default, from 300 to 86400), and has no grace.
3. The SDK renews the lease in the background when `floating.renewFraction` of its life has passed (0.5 by default, from 0.2 to 0.8). With `autoRefresh` on, the default in TypeScript, nothing else is needed. In Go, set `AutoRefresh: true`.
4. A refresh never signs past the live lease of the instance. Without a live lease, the refresh answers with the reason `lease_not_found` and the SDK takes a new seat.

An instance that crashes or loses the network stops renewing, and its lease ends by itself. Without a network and without a borrow the app moves to `expired` when the lease ends, because a floating document has no grace. The license screen of `@marquekey/sdk/ui` explains it to the user.

If you shrink the pool and the live leases are more than the new size, the extra leases keep working until they end and are not renewed: the renewal answers `pool_exhausted`.

## Release the seat when the app closes

Call `release` when the app exits so the next machine can take the seat at once:

```ts
process.on("SIGTERM", async () => {
  await license.release();
  process.exit(0);
});
```

In Go, `lic.Release(ctx)`. After a release the SDK drops the document and keeps where to ask for a new one: the next start, or a `refresh`, takes a seat again in the background.

## Borrow a seat

A laptop that leaves the network can borrow a seat for longer than a lease:

```ts
await license.borrow(3 * 24 * 60 * 60);
```

In Go, `lic.Borrow(ctx, seconds)`. The server signs a document for that long, up to `floating.borrowMaxSeconds` (604800 seconds by default, from 3600 to 2592000); a longer borrow fails with `borrow_too_long`. The borrowed seat stays taken until it ends or until the app calls `release`. A borrowed document that was copied before the release keeps verifying on that machine until it ends: keep `floating.borrowMaxSeconds` short if that matters to you.

## Offline machines

A machine that never reaches the server can only take a borrowed seat. An offline activation or refresh of a floating license without a borrow fails with `floating_offline_requires_borrow`. Pass `borrowSeconds` together with the request to `POST /v1/licenses/{id}/offline-activations` or `POST /v1/activations/{id}/offline-refresh`, or on its line of a batch (see [Air-gapped networks with a relay](/guides/air-gapped-relay)). Behind a relay the lease is not renewed by itself.

## See and cut leases

`GET /v1/floating/licenses/{id}/leases` lists the leases of a license with the machine, the kind (`lease` or `borrow`), the status and when it ends. It needs the scope `activations:read`.

`POST /v1/floating/leases/{id}/revoke` cuts a lease: the seat is free at once and that instance stops renewing, so its document ends by itself. It needs the scope `floating:operate`, or a member with `licenses:operate`, and it works without `licenses.floating`. The SDK of that instance waits until its document ends before it asks for a seat again.

The events `lease.denied` and `lease.expired` reach your webhooks.

## Errors

| Code | Meaning |
|---|---|
| `pool_exhausted` (409) | Every seat of the pool is in use. Close the app on another machine, or buy more seats |
| `lease_not_found` (404) | The instance has no such lease. The SDK takes a new seat by itself |
| `borrow_too_long` (422) | The borrow is longer than `floating.borrowMaxSeconds` |
| `floating_offline_requires_borrow` (422) | An offline request of a floating license without `borrowSeconds` |

## Next

- [Limits and activations](/guides/limits-and-activations)
- [Air-gapped networks with a relay](/guides/air-gapped-relay)
- [SDK error codes](/errors/sdk-errors)
