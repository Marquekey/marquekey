---
title: The license format
description: The open format of Marquekey licenses, so any language can verify them offline.
---

Marquekey licenses are signed documents. The format is open and independent from the server: a verifier needs only the public key of the product.

## What is signed

A license document names the product, the plan, features, limits, the instance it is bound to, its dates and the grace period. It is signed by an issuer certificate that chains to a root of the product.

## Build your own verifier

Anyone can write a verifier by following the specification and passing the conformance vectors.

- [Format specification](/format/spec): the normative text, written so that a verifier can be implemented from it alone.
- [Test vectors](/format/vectors): what each category covers and how to download them.
- [Conformance guide](/format/conformance): the runner protocol, `marquekey conformance` and how to get listed.
- [SDKs](/sdks): the official and community SDKs that pass the vectors.

## Why open

A customer who can inspect how a license is verified, offline and without calling you, trusts it more. Keeping the format open also means no SDK is the only way to use your licenses.
