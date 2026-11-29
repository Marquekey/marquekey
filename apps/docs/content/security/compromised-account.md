---
title: Compromised account runbook
description: Close sessions, reset the password and the second factor, remove or demote the member, recover an owner who lost access and read the sign-in events.
---

Use this page when someone else may have signed in as a member of your vendor, or a member lost the device that holds their second factor.

## Close the sessions

- The person can close their own sessions: `GET /v1/sessions` lists them, `DELETE /v1/sessions/{id}` closes one and `POST /v1/sessions/revoke-others` closes every one except the current. Each close leaves `user.sessions_revoked`.
- A password change (the auth route `POST /change-password`, served under the auth path of the API) closes the other sessions, and a password reset closes all of them.
- Removing the member from the vendor closes their sessions in it and revokes their API keys (see below).
- Resetting the second factor as the operator signs the account out everywhere (see below).

An owner cannot close the sessions of another member from the API. Use one of the last three.

## Reset the password

The person asks for the reset email with the auth route `POST /request-password-reset`, from the sign-in screen. The link works for `auth.passwordResetLinkMinutes` (60 minutes by default, from 10 to 1440), and the auth route `POST /reset-password` with the new password signs out every session. The event is `user.password_changed` with `via` `reset`.

There is no button that forces a reset on another member. If you cannot wait for the person, remove the member and invite them again (see below).

## Second factor and passkeys

The person manages their own: the auth routes `POST /two-factor/disable`, `POST /two-factor/generate-backup-codes`, `GET /passkey/list-user-passkeys` and `POST /passkey/delete-passkey`. After a compromise, delete the passkeys and the authenticator you do not recognize and generate new backup codes. Events: `user.second_factor_enabled` and `user.second_factor_disabled`.

If the person lost the device, the operator resets the second factor on the server:

```bash
sudo marquekey-admin user reset-2fa <email>
```

It removes the authenticator app and every passkey, signs out every session, and the next sign-in asks to set up a second factor again. The event is `user.second_factor_reset` with `via` `admin`.

## Remove the member or lower the role

- Lower the role with `PATCH /v1/users/{id}` (`marquekey api users update <id> --role <role>`). Event: `user.role_changed`. Invitations above the new role that the member sent are revoked.
- Remove the member with `DELETE /v1/users/{id}` (`marquekey api users remove <id>`). It revokes their invitations and API keys of the vendor, closes their sessions in it and leaves `user.removed`. It asks you to confirm it is you.
- A member that belongs to other vendors keeps those: remove them in each.
- The owner passes the role on with `POST /v1/users/{id}/transfer-ownership` before leaving.

After removing, rotate anything the account could read and never rotated: see [Leaked credential](/security/leaked-credential).

## The owner lost access

1. If the owner only lost the second factor, run `marquekey-admin user reset-2fa <email>` as above, then they sign in and reset the password if needed.
2. If the owner is also the operator of the instance and cannot sign in, another owner can take the role only from the server: `sudo marquekey-admin operator set <email>` makes an existing owner the operator.
3. The operator can open break-glass access to act in the vendors while no owner can. Open it with `POST /v1/break-glass` (`marquekey api break-glass open --level read|admin --minutes <n> --reason "<why>"`). It needs a signed-in operator session with a second factor and a recent confirmation, the reason has a minimum length, and it lasts at most `breakGlass.maxMinutes` (60 minutes by default, from 5 to 1440). A `read` grant cannot write. List grants with `GET /v1/break-glass` and close one with `DELETE /v1/break-glass/{id}` (`marquekey api break-glass revoke <id>`) as soon as you are done.

Every grant leaves `break_glass.opened` and `break_glass.revoked` in the audit of every vendor, with the reason and the expiry.

## Read the audit

List the events of the person with `GET /v1/events?actorId=<userId>` (`marquekey events list --actor-id <userId> --from <date>`), or search with `GET /v1/events/search` on the capability `audit.advanced`. The sign-in events are:

| Event | Meaning | In `data` |
|---|---|---|
| `user.signed_in` | A sign-in completed | `method` and `sessionId` |
| `user.sign_in_failed` | A password, second factor or confirmation failed | `step`: `sign_in`, `second_factor` or `reauthentication` |
| `user.locked_out` | Too many failures locked the account | `step` and `lockedUntil` |

An account locks after `auth.lockoutAttempts` failures (10 by default, from 3 to 50) for `auth.lockoutMinutes` (15 minutes by default, from 1 to 1440). The events appear in the vendors where the account is a member.

Look for, in this order: a `user.signed_in` you do not recognize, a run of `user.sign_in_failed` followed by `user.signed_in`, any `user.second_factor_disabled`, `user.password_changed`, `api_key.created`, `user.role_changed` and `user.removed` caused by that user, and `break_glass.opened`.

Each event of a person or an API key stores the IP of the request cut to its network: `a.b.c.0/24` for IPv4 and the first groups of an IPv6 address. It is stored in the `ip_truncated` column of the `events` table and is not returned by the API.

Send the same filters to your SIEM destination (capability `events.siem`, `GET /v1/siem/destinations`) to correlate with other systems.

## Confirm it is closed

- `GET /v1/sessions`, run by the person after the reset, lists only the new session.
- `GET /v1/api-keys` shows the keys they made as `revoked`.
- `GET /v1/users` shows the member with the right role, or not at all.
- No `user.signed_in` for that account from a session you did not open after the close.

## Next

- [Leaked credential](/security/leaked-credential)
