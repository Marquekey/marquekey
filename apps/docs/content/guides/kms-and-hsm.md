---
title: KMS and HSM keys
description: Keep the keys that sign licenses in HashiCorp Vault, Google Cloud KMS or an HSM over PKCS#11, and what happens when the key service does not answer.
---

By default the server keeps the issuer keys, and the root in simple mode, encrypted with `MARQUEKEY_KEK`. With a key management service the private key never leaves the service: the server asks it to sign each document.

Adding keys of a key management service needs an Enterprise license with `trust.kms`. If the license ends, the keys already in use keep signing, because an instance without a signed document cannot renew. Adding keys and moving an issuer to a key of the service answer `feature_not_licensed`. Moving an issuer back to the server is a normal rotation and always works.

## Providers

| Provider | `provider` | `keyRef` | `credentials` |
|---|---|---|---|
| HashiCorp Vault Transit | `vault_transit` | `<mount>/<key name>`, optionally `@<version>`, of an `ed25519` key | `address`, `token` and optionally `namespace` |
| Google Cloud KMS | `gcp_kms` | `projects/<project>/locations/<location>/keyRings/<ring>/cryptoKeys/<key>/cryptoKeyVersions/<n>` of an `EC_SIGN_ED25519` key | `clientEmail` and `privateKey` of a service account |
| PKCS#11 (HSM) | `pkcs11` | The label of the key on the token | `label` of the token and its `pin` |

The key must be Ed25519. For Vault without a version, the server pins the latest version of the key when you add it, and the response shows `keyRef` with that version.

For PKCS#11 the server needs the PKCS#11 library of the vendor of your HSM inside its container, and `MARQUEKEY_PKCS11_MODULE` set to the absolute path of that library. Without it, a `pkcs11` key cannot be added. The installer does not mount the library for you.

A Vault on a private address is refused until the operator of the instance turns on `kms.allowPrivateAddresses` with `PATCH /v1/settings/instance`. On Marquekey Cloud it stays off.

## Add a key

Every route of this page needs an owner with a signed-in session (permission `roots:manage`). API keys cannot use them.

1. Create the key in the service.
2. Add it with `POST /v1/kms-keys`: `provider`, `keyRef`, `purpose` and `credentials`.

```json request POST /v1/kms-keys
{
  "provider": "vault_transit",
  "keyRef": "transit/acme-issuer",
  "purpose": "issuer",
  "credentials": { "address": "https://vault.marquekey.com", "token": "<vault token>" }
}
```

The server reads the public key, signs a test message and verifies it. A key that is not Ed25519 answers `kms_key_not_ed25519`. A service that does not answer, or refuses the credentials, answers `invalid_request`. The credentials are stored encrypted and never come back.

3. Check it at any time with `POST /v1/kms-keys/{id}/test`, which answers `isWorking`.

`purpose` says what the key signs, and a key signs for one issuer or root only: using it a second time answers `kms_key_in_use`.

| `purpose` | Use it with |
|---|---|
| `issuer` | `POST /v1/kms-keys/{id}/rotate-issuer` with `productId`: rotates the issuer of the product, in the mode of your session, to this key. For a reseller with the topology `tenant`, `POST /v1/kms-keys/{id}/reseller-issuer` with `resellerId` |
| `distribution` | `POST /v1/kms-keys/{id}/distribution-issuer` with `productId`: the issuer that signs brands |
| `root` | `POST /v1/kms-keys/{id}/root` with `productId` and optionally `minVersion`: adds a root of the product whose key lives in the service. It also needs `trust.rotation` |

In chain mode, `rotate-issuer` answers with the `request` of the new issuer: sign it in `marquekey-root` and install the certificate as with any issuer (see [Issuer rotation and revocation](/guides/issuer-rotation-and-revocation)). `marquekey-root` itself never uses a key management service.

## When the service does not answer

- A refresh answers without a new document (`changed: false`), so the instances keep the document they have and the grace covers a long outage.
- A new activation answers `kms_unavailable` (503). Try it again when the service is back.
- The owner is told, and the server waits `kms.failureBackoffSeconds` (30 seconds by default, from 0 to 600) before it tries a failing key again.
- The public key is cached for `kms.publicKeyCacheSeconds` (300 seconds by default, from 0 to 3600). Only the public key is cached.

## Remove a key

`DELETE /v1/kms-keys/{id}` retires a key that no issuer or root uses. The key stays in the list with the status `retired` and no longer counts toward your key limit. A key in use answers `kms_key_in_use`: rotate the issuer to another key, or back to the server with `POST /v1/products/{id}/modes/{mode}/issuers/rotate`, first.

## Errors

| Code | Meaning |
|---|---|
| `kms_key_not_ed25519` (422) | The key in the service is not Ed25519 |
| `kms_key_in_use` (409) | The key already signs for an issuer or a root |
| `kms_unavailable` (503) | The service does not answer. The server keeps the current document and tries again |

## Next

- [Simple mode and chain mode](/guides/simple-mode-and-chain)
- [Issuer rotation and revocation](/guides/issuer-rotation-and-revocation)
- [High availability](/self-hosting/ha)
