---
title: Email templates
description: Edit the emails customers receive, the variables you can use, the sender and how test mode delivers them.
---

Marquekey sends the emails about licenses, trials, payment links and sign in with your brand. Receipts, invoices and failed payment notices are sent by Stripe.

## Templates

Each email has a key and a default text in English, Spanish and Brazilian Portuguese. You can replace the subject and the body per language, for the whole vendor or for one product. The layout (logo, colors, footer with legal links) comes from your brand and cannot be edited.

| Key | When it is sent |
|---|---|
| `license_key` | A license is created, you send the key or the customer rotates it |
| `order_ready` | A purchase is paid |
| `magic_link` | A customer signs in |
| `trial_started`, `trial_ending`, `trial_ended` | The life of a trial |
| `subscription_ending` | A subscription is set to cancel at the end of the period |
| `renewal_upcoming` | A license without a live subscription is about to end |
| `payment_grace` | The contract ended without payment and grace is running |
| `limit_reached` | A limit is reached, only if you turn on `emails.limitReachedToCustomers` |
| `payment_link` | A payment link is sent |
| `activation_link` | An activation link is sent by email |
| `sales_contact_received` | Copy of a Contact sales form |
| `takeover_notice` | An instance takes over an activation |
| `usage_preview`, `usage_invoiced` | Usage billing |

The `activation_link` email is not sent yet; see [Activation by link and QR](/selling/activation-links#not-available-yet).

## Edit and preview

```http
GET    /v1/email-templates
PUT    /v1/email-templates/license_key
DELETE /v1/email-templates/license_key?locale=en
POST   /v1/email-templates/license_key/preview
POST   /v1/email-templates/license_key/send-test
```

The body of `PUT` is `locale`, `productId` (`null` for the whole vendor), `subject` and `bodyMd`:

```json
{
  "locale": "en",
  "productId": null,
  "subject": "Your {{product.name}} key",
  "bodyMd": "Hi {{customer.name}},\n\nYour key is {{license.key}}."
}
```

Bodies are Markdown without raw HTML. Every value is escaped. Delete a template to go back to the default.

## Variables

Each key has a closed list of variables, shown by the list call and the editor. Every email also has `{{brand.name}}`, `{{brand.supportEmail}}` and `{{brand.supportUrl}}`. Examples: `{{customer.name}}`, `{{product.name}}`, `{{license.key}}`, `{{portal.url}}`, `{{trial.endsAt}}`. An unknown variable fails with `template_variable_unknown`.

## Send a test

Send test delivers the rendered email to your own address, and preview shows it in light and dark without sending anything.

## Sender

By default emails go out through the SMTP of the instance. To send from your domain, set an address and name and, if you need it, your own SMTP host, port, security, user and password (stored encrypted). Use `POST /v1/email-settings/dns-check` to read the SPF, DKIM and DMARC records of the sender domain. The check only reads DNS: Marquekey does not sign with your DKIM key. Replies go to the support email of your brand.

## Test mode

Emails of test mode follow the setting `emails.testModeDelivery`:

- `members_only` (default): only users of your vendor receive them.
- `capture_only`: nobody receives them.

Suppressed emails are kept and visible in the dashboard with their preview, so you can check them without sending anything.

## Next

- [Domains and TLS](/selling/domains-and-tls)
