---
title: Activation by link
description: Activate an instance with a link or a code, and activate an offline machine from the portal with a file or pasted text.
---

These flows let a customer activate an instance without pasting a long license key, and without network access on the machine when needed.

## Activation by link

1. Support users and above create a link for a license from the dashboard (`POST /v1/licenses/{id}/activation-links`). A customer with the manager role does the same from the portal.
2. The answer has the `url`, a code like `ABCD-EFGH` and `expiresAt`. The code is shown once and only a hash is stored.
3. On the machine, opening `{portalUrl}/a/{code}` shows your brand, the product and the plan, and two options: open the product with a deep link, or type the code in the license screen.
4. The product redeems the code:

```ts
const license = await Marquekey.redeemActivationCode(options, code);
```

In Go, the same call is `marquekey.RedeemActivationCode(ctx, cfg, code)`.

The deep link uses the scheme your product declares in the store settings (`deepLinkScheme`), for example `myapp://activate?code=...&server=...`. The link never mentions Marquekey.

## Security

- The code has 40 bits of entropy, works once and expires after `activationLinks.ttlMinutes`.
- A used, expired, unknown or foreign code all answer `activation_code_invalid`, so a code reveals nothing.
- Attempts are limited per IP per hour, with `activation_code_rate_limited`.
- A rejected redeem, for example `instance_limit_reached`, does not consume the link.
- The license key never travels.

## Not available yet

The `activation_link` email is not sent yet. Share the URL by another channel.

## Offline activation in the portal

A machine that can never reach the server produces a request with the SDK as a file or as text. A customer with network access opens `{portalUrl}/{slug}/offline`, signs in as a manager and provides the request:

- Upload the file.
- Paste the text of the request.

The request is signed with the hybrid post-quantum signature, so it is larger than a QR code can carry. That is why the portal takes a file or text and nothing else: there is no camera scan, and no link fills the request in.

The request can be an activation, a renewal or a deactivation. The page answers with a bundle to download as a file and carry back to the machine. The answer is a file only: the answer does not travel as a code or in a link.

Requirements:

- The Client Portal and the offline switch are on. Otherwise the answer is `portal_disabled`.
- The plan allows offline use. A store license without it fails with `offline_not_included`.
- The license is not a trial started from the product (`managed_by_trial`).

If you turn the offline switch off, you can still upload requests from the dashboard.

## Next

- [Offline and air-gapped](/guides/offline-and-air-gapped)
- [Store and portal URL contract](/selling/url-contract)
