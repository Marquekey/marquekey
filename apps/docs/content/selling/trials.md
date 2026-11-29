---
title: Trials from your product
description: Let a user start a trial from inside your product, how the request and the claim work and the limits against abuse.
---

A trial gives a customer a license for a short time without paying. There are three ways to start one: from your product, from the store and from the dashboard.

## Before you start

- Create a plan whose default term is `trial`. Its length comes from the trial days of the store settings (`trials.defaultDays` when unset).
- Turn on the Trials switch for the product. In live mode this needs the product to have gone live.
- Trials need the store, because the user signs in and starts the trial there.

## From your product

```ts
const availability = await Marquekey.trialAvailable(options);
if (availability.available) {
  const url = await Marquekey.trialUrl(options, { returnUrl: "https://app.marquekey.com/license" });
  if (url !== null) {
    openBrowser(url);
  }
}
```

1. `trialAvailable` never throws. It answers `{ available, days }` and is safe to call on every render of the license screen.
2. `trialUrl` signs a trial request with the instance key and posts it to `POST /v1/instance/trial/requests` with `{ request, mode }`. The server keeps it for `trials.requestMaxAgeMinutes` and answers 201 `{ url }`, a short link like `{storeUrl}/{slug}/trial#id=trq_...` (in test mode `{host}/test/{slug}/trial#id=trq_...`). The signed request does not travel in the URL, which stays under 2,083 characters even with post-quantum signatures. `trialUrl` is async and returns `null` when the trial offer says no trial is available. If the store or trials were turned off in the meantime, the call fails with `trials_disabled`: the server answers 404 when the store or trials are off, or when the host belongs to a reseller. The id is in the fragment, so servers do not see it, and only a hash of it is stored.
3. The store asks the user to sign in and shows "Try {product} for N days" with a Start trial button. It does not redirect by itself: it then shows a "Back to {host}" button to your `returnUrl`, which must be https (a loopback address is allowed in test mode).
4. Your product calls `claimTrial` to receive the license. It makes one attempt, so you choose the pace. The server answers `trial_pending` until the user has finished. The user has `trials.requestMaxAgeMinutes` (30 minutes by default, from 5 to 60) from the moment the link was created to start the trial in the store; after that, or when the id was already used, the store answers `trial_request_not_found` and the buyer requests the trial again from your product with `trialUrl`. Expired requests are purged. Once the trial exists, the claim works while the trial license is valid.

In Go, `marquekey.TrialURL(cfg, opts)` and `marquekey.ClaimTrial(ctx, cfg)` do the same. `TrialURL` returns an empty string when no trial is available.

The key of a trial started from the product activates only the instance that asked for it. Any other instance fails with `trial_instance_mismatch`.

## No offline files for these trials

A trial started from the product lives with the instance that asked for it and is renewed only with a network. Offline activation, renewal and deactivation fail with `managed_by_trial` by every path: dashboard, API, CLI and portal. Converting the trial removes the restriction.

## From the store and from the dashboard

- From the store, the user opens `{storeUrl}/{slug}/trial`, signs in and receives a key by email. It is not tied to an instance.
- From the dashboard, sales and higher roles create a trial with `POST /v1/trials` and `{ productId, customerId, instance? }`. With `instance` the key activates only that instance. The key goes by email to the customer.

## Limits against abuse

One trial per customer, per store account, per instance and per public key, for each product and mode. A customer who already bought cannot start a trial (`trial_used`). A limit of trials per truncated IP per day applies, and the email must be verified. Repeating the same request returns the same trial.

## Extend and convert

- The customer can extend once, from the portal, while the trial is active or up to 30 days after it ended.
- Sales can extend up to a total set by `trials.salesMaxExtensionDays`; beyond it the answer is `trial_extension_limit`.
- Buying in the store on top of the trial, or `POST /v1/trials/{id}/convert`, converts it. The license and the key stay the same and the channel changes to `store` or `sales`.
- The customer gets emails before the end and when it ends, with Buy, Extend and Contact sales.

## When it ends

The refresh answers that the contract ended and the SDK moves to `expired` without grace. Nothing is deleted.

## Next

- [Sale modes and switches](/selling/sale-modes)
- [Store and portal URL contract](/selling/url-contract)
