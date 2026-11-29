---
title: Leaked credential runbook
description: Revoke or rotate an API key, a CLI session, a webhook secret, a Stripe key, a reseller exchange token or the KEK, and confirm it is closed.
---

Use this page when a credential of Marquekey appeared where it should not: a commit, a log, a ticket, a laptop you lost. Work in this order for any credential:

1. Close it. Revoke or rotate it first and investigate after.
2. Read the audit for what it did while it was open.
3. Confirm it is closed.

## Read the audit

Every credential below leaves events. List them with `GET /v1/events`, filtered by `actorId` (the id of the API key, or of the user whose session leaked), `action` and a `from` date. With the CLI:

```bash
marquekey events list --actor-id <id> --from <date> --all
```

With the capability `audit.advanced`, `GET /v1/events/search` also filters by text and by JSON in `data`, and `GET /v1/audit/chain/verify` checks that the audit was not edited. A destination of the capability `events.siem` (`GET /v1/siem/destinations`) receives the same events in your SIEM: search there for the same `actorId` and the same actions. If a destination was paused or failed while the credential was open, send the gap again with `POST /v1/siem/destinations/{id}/replay`.

Test and live are separate: look in the mode where the credential lived.

## API key

An API key lives in one mode. Rotate it without downtime:

1. Create the replacement with `POST /v1/api-keys` (`marquekey api api-keys create`). The secret is shown once.
2. Put it where the old one was used.
3. Revoke the leaked one with `DELETE /v1/api-keys/{id}` (`marquekey api api-keys revoke <id>`).

If the leak is urgent, revoke first and create the replacement after.

Audit: `api_key.created` and `api_key.revoked`; the events the key caused have `actorType` `api_key` and its id as `actorId`.

Confirm: `GET /v1/api-keys` shows the key with `status` `revoked`, and a request with it answers `401` with `credential_revoked`. Compare `lastUsedAt` with the time of the leak to know whether it was used.

A key also dies when the person who created it is removed from the vendor (see [Compromised account](/security/compromised-account)).

## CLI session and token

A CLI session is a session of the kind `cli`.

- On the computer: `marquekey auth logout` closes the CLI session on the server and removes the profile. `marquekey auth logout --all` does it for every profile. A profile that uses an API key only leaves the computer: revoke the key as above.
- From any other place, as the person who owns the session: `GET /v1/sessions` lists them, `DELETE /v1/sessions/{id}` closes one (`marquekey api sessions revoke <id>`) and `POST /v1/sessions/revoke-others` closes every session except the one you use.
- A token pasted in a script as `MARQUEKEY_TOKEN` is one of these sessions or an API key: close the session or revoke the key it names.

Audit: `cli.session_revoked`, and `user.signed_in` for the sign-ins that created the session.

Confirm: `GET /v1/sessions` no longer lists it, and `marquekey auth status` with that token fails.

If you cannot reach the person who owns the session, remove or reset the account instead.

## Webhook secret

Rotate with `POST /v1/webhooks/{id}/rotate-secret` (`marquekey api webhooks rotate-secret <id>`). The response carries the new `signingSecret` once. Put it in your receiver at once.

During the overlap the old secret still signs, and the webhook shows `dualSigningUntil`. The overlap is `webhooks.secretOverlapSeconds` (86400 seconds by default, from 3600 to 259200). If the old secret leaked, lower it to the minimum in the settings before you rotate, and make the receiver accept only the new secret.

Audit: `webhook.secret_rotated`. Look at `GET /v1/webhooks/{id}/deliveries` for deliveries sent while the secret was open. If the receiver URL was also exposed, change it with `PATCH /v1/webhooks/{id}`, or remove the webhook with `DELETE /v1/webhooks/{id}`.

Confirm: after the overlap `GET /v1/webhooks/{id}` shows `dualSigningUntil` as `null`, and the receiver rejects a payload signed with the old secret.

The signing secret of `marquekey listen` is separate: `POST /v1/dev/listen/rotate-secret` replaces it for your credential.

## Stripe key and restricted key

Marquekey cannot cancel a key at Stripe. Do it in two places:

1. In the Stripe dashboard, create a new restricted key in the same mode (`rk_test_` or `rk_live_`) and delete the leaked one.
2. In Marquekey, give the new key to the same connection with `POST /v1/stripe/connections/{id}/reconnect` (`marquekey api stripe-connections reconnect <id> --secret-key ...`). It must be the same Stripe account. The call recreates the webhook endpoint, so its signing secret changes too.

If you cannot reconnect, `DELETE /v1/stripe/connections/{id}` removes the endpoint. It fails with `stripe_in_use` while subscriptions are live, unless you send `force` and type the account id in `confirm`. Checkout and payment links stay off until a connection is back.

If the leaked key is the platform key of Stripe Connect, the operator of the server loads the new one with `marquekey-admin stripe connect set test` or `marquekey-admin stripe connect set live`, which reads `{"clientId": "ca_...", "secretKey": "sk_..."}` from the standard input.

Audit: `stripe.connected`, `stripe.disconnected` and `stripe.connection_error`. The Stripe dashboard shows what the key did on the Stripe side.

Confirm: `POST /v1/stripe/connections/{id}/test` succeeds, `GET /v1/stripe/connections` shows the connection as `active`, and Stripe lists no active use of the old key. If Stripe revoked the key first, the connection is `revoked` and the owner got the notice `stripe.connection_lost`.

## Reseller exchange token

The exchange token only reads the certificate of a reseller that runs its own server. Regenerate it with `POST /v1/resellers/{id}/exchange-token` (`marquekey api resellers regenerate-exchange-token <id>`). Only the owner can, it asks you to confirm it is you, it needs the capability `resellers.issuers`, and it invalidates the previous token.

Send the new token to the reseller, who stores it on its server with `PUT /v1/products/{id}/reseller-exchange` (`marquekey api reseller-exchange configure <id>`). Check it with `POST /v1/products/{id}/reseller-exchange/sync`.

Audit: `reseller.exchange_token_regenerated`.

Confirm: the sync of the reseller works with the new token, and a request with the old one is rejected.

## Other tokens

- Platform token of the operator: `GET /v1/platform-tokens` lists them and `DELETE /v1/platform-tokens/{id}` revokes one (`marquekey api platform-tokens revoke <id>`). Audit: `platform_token.created` and `platform_token.revoked`.
- SCIM token (capability `auth.sso`): `DELETE /v1/scim/tokens/{id}` revokes one (`marquekey api scim-tokens revoke <id>`) and `POST /v1/scim/tokens` creates the replacement.

## KEK

`MARQUEKEY_KEK` wraps the data keys that seal every secret in the database. Rotating it does not change the data keys, so it protects you from a leak of the `.env` file or of a backup made from now on, not from someone who already holds a copy of the database and the old KEK.

On the server, as the operator:

```bash
sudo marquekey-admin kek rotate
```

The command writes a new `MARQUEKEY_KEK`, keeps the old one as `MARQUEKEY_KEK_PREVIOUS`, wraps the data keys with the new one and takes a backup. Copy `/opt/marquekey/.env` outside the server, then finish:

```bash
sudo marquekey-admin kek rotate --finish
```

It checks in a new container that every data key opens with the new KEK alone and removes `MARQUEKEY_KEK_PREVIOUS`. If it fails, nothing is removed: run `kek rotate` again.

If someone also had the database, treat what it seals as exposed and rotate it too: webhook secrets, Stripe keys, and the issuer keys (see [Issuer rotation and revocation](/guides/issuer-rotation-and-revocation)). In simple mode the root is sealed by the KEK as well.

Audit: the KEK leaves no event when it is used, so read the access logs of the host and the backups taken since the leak.

Confirm: `/readyz` is healthy after `--finish`, `MARQUEKEY_KEK_PREVIOUS` is gone from `/opt/marquekey/.env`, and the backup that follows restores with the new `.env` (see [Install](/self-hosting/install)).

## Next

- [Compromised account](/security/compromised-account)
- [Issuer rotation and revocation](/guides/issuer-rotation-and-revocation)
