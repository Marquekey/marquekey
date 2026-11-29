---
title: Test and live mode
description: How test and live mode differ, what each key can do and how to switch an integration to live.
---

Every product has two modes. Test mode is for building the integration; live mode is for customers.

## Two separate worlds

Test and live have their own keys, roots, licenses, customers and data. Nothing is shared between them, so a license made in test never works against a live public key and the other way around. A mismatch fails with `mode_mismatch`.

## Keys

- Public keys start with `mk_pub_test_` or `mk_pub_live_`. They are safe to ship in your app.
- Secret API keys start with `mk_sk_test_` or `mk_sk_live_`. Keep them on your servers.

## Going live

Going live is a deliberate action in the dashboard, not an API call. It needs a signed-in dashboard session, so API keys and the CLI cannot do it. Test data can be deleted from the dashboard at any time.

## Request logs

In test mode the dashboard keeps the recent requests with their responses so you can see why an activation failed. Live mode keeps no request logs.
