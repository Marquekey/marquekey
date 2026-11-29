---
title: Whitelabel messages
description: Put your own name, colors, links and texts on everything the SDK shows to your customers.
---

The SDK shows messages to your customers in the license screen, the React gate and the guard responses. Those messages are yours: they carry your brand and never mention Marquekey.

## What you can change

- **Brand:** name, logos, colors and links (support, store, portal). Set them in the dashboard; the SDK reads them from the public branding of your product, so a change reaches installed apps without a new release.
- **Texts:** five messages have a key: `sdk.expired`, `sdk.grace`, `sdk.featureNotLicensed`, `sdk.instanceLimitReached` and `sdk.unlicensed`. The TypeScript SDK applies the overrides of the first three and of `sdk.unlicensed`; the API accepts `sdk.instanceLimitReached`, but the SDK does not use it yet and keeps its built-in text. The Go SDK applies no text overrides. The other messages of the SDK keep their text. Override a key per product or for the whole vendor, per language. A product text wins over a vendor text, and the language of your default fills the gaps. An empty text counts as no override.
- **Placeholders:** each message fills its own placeholders, listed below. The server does not check the placeholders you write: a name the SDK does not fill is shown as it is, braces included.

| Key | Placeholders |
|---|---|
| `sdk.expired`, `sdk.grace`, `sdk.unlicensed` (license screen) | `{vendorName}`, `{date}`, `{graceUntil}`, `{renewUrl}`, `{upgradeUrl}`, `{storeUrl}`, `{portalUrl}` and `{supportUrl}` |
| `sdk.featureNotLicensed` (guard response) | `{feature}`, `{vendorName}`, `{upgradeUrl}` and `{supportUrl}`; there is no `{date}` |
| `sdk.instanceLimitReached` | Not applied by the SDK yet |

`{n}` is the number of activations or the limit in the built-in messages `instance_limit_reached` and `limit_reached`, and `{retryAfter}` and `{limitLabel}` belong to the takeover rate limit and `limit_reached`. Those messages have no working key: you cannot override them.

## In the code

Pass `brand` to the license screen to override the branding in one place, and `locale` to force a language. The SDK ships English, Spanish and Portuguese. Your override of a key wins over the built-in text, in any language.

```ts
licenseScreenHandler(license, { authorize, brand: { name: "Acme", accent: "#1d4ed8" } });
```

## What stays out of the messages

Messages for your customers never include the error code, the license server or the word Marquekey. Developer messages (in logs and exceptions) keep the code and a link to its page in [Error codes](/errors/overview).
