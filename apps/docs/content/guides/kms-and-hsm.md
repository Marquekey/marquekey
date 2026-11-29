---
title: KMS and HSM keys
description: Keep the keys that sign licenses in Google Cloud KMS or an HSM over PKCS#11: the two keys each needs, the size limit, and outages.
---

By default the server keeps the issuer keys, and the root in simple mode, encrypted with `MARQUEKEY_KEK`. With a key management service the private key never leaves the service: the server asks it to sign each document.

A key of the service is two keys of the same provider and the same credentials: one ML-DSA-65 key and one Ed25519 key. The hybrid signature `mldsa65-ed25519` needs both. Create them only for Marquekey and never use them for anything else. The ML-DSA-65 half is never stored on the server.

Adding keys of a key management service needs an Enterprise license with `trust.kms`. If the license ends, the keys already in use keep signing, because an instance without a signed document cannot renew. Adding keys and moving an issuer to a key of the service answer `feature_not_licensed`. Moving an issuer back to the server is a normal rotation and always works.

## Providers

| Provider | `provider` | `mldsaKeyRef` and `ed25519KeyRef` | `credentials` |
|---|---|---|---|
| Google Cloud KMS | `gcp_kms` | The resource name of a key version: `projects/<project>/locations/<location>/keyRings/<ring>/cryptoKeys/<key>/cryptoKeyVersions/<n>`. The ML-DSA-65 key is `PQ_SIGN_ML_DSA_65` or `PQ_SIGN_ML_DSA_65_EXTERNAL_MU`, and the Ed25519 key is `EC_SIGN_ED25519` | `clientEmail` and `privateKey` of a service account |
| PKCS#11 3.2 (HSM) | `pkcs11` | The label of each key on the token. The ML-DSA-65 key signs with `CKM_ML_DSA` and the Ed25519 key with `CKM_EDDSA` | `label` of the token and its `pin` |

Both keys must be in the same service and use the same credentials. The server signs with the external mu of the document in Google Cloud KMS, so the ML-DSA-65 half has no size limit there. The Ed25519 half signs data up to 64 KiB (see [Size limit](#size-limit)).

For PKCS#11 the server needs the PKCS#11 library of the vendor of your HSM inside its container, and `MARQUEKEY_PKCS11_MODULE` set to the absolute path of that library. Without it, a `pkcs11` key cannot be added. The installer does not mount the library for you. The library must implement PKCS#11 3.2: Kryoptic works and SoftHSM v2 does not.

HashiCorp Vault Transit is not supported: its ML-DSA is Enterprise-only and experimental. AWS KMS is not supported yet.

## Add a key

Every route of this page needs an owner with a signed-in session (permission `roots:manage`). API keys cannot use them.

1. Create the two keys in the service.
2. Add them with `POST /v1/kms-keys`: `provider`, `mldsaKeyRef`, `ed25519KeyRef`, `purpose` and `credentials`.

```json request POST /v1/kms-keys
{
  "provider": "gcp_kms",
  "mldsaKeyRef": "projects/acme/locations/global/keyRings/licensing/cryptoKeys/issuer-mldsa/cryptoKeyVersions/1",
  "ed25519KeyRef": "projects/acme/locations/global/keyRings/licensing/cryptoKeys/issuer-ed25519/cryptoKeyVersions/1",
  "purpose": "issuer",
  "credentials": { "clientEmail": "signer@acme.iam.gserviceaccount.com", "privateKey": "<service account key>" }
}
```

The server reads both public keys and proves that it holds the private keys by signing 32 random bytes in the domain `key-proof:v1` and verifying the hybrid signature. A key with the wrong algorithm answers `kms_key_wrong_algorithm`. A service that does not answer, or refuses the credentials, answers `invalid_request`. The credentials are stored encrypted and never come back.

3. Check them at any time with `POST /v1/kms-keys/{id}/test`, which answers `isWorking`. It runs the same proof of possession.

`purpose` says what the keys sign, and a pair signs for one issuer or root only: using it a second time answers `kms_key_in_use`.

| `purpose` | Use it with |
|---|---|
| `issuer` | `POST /v1/kms-keys/{id}/rotate-issuer` with `productId`: rotates the issuer of the product, in the mode of your session, to this key. For a reseller with the topology `tenant`, `POST /v1/kms-keys/{id}/reseller-issuer` with `resellerId` |
| `distribution` | `POST /v1/kms-keys/{id}/distribution-issuer` with `productId`: the issuer that signs brands |
| `root` | `POST /v1/kms-keys/{id}/root` with `productId` and optionally `minVersion`: adds a root of the product whose key lives in the service. It also needs `trust.rotation` |

In chain mode, `rotate-issuer` answers with the `request` of the new issuer: sign it in `marquekey-root` and install the certificate as with any issuer (see [Issuer rotation and revocation](/guides/issuer-rotation-and-revocation)). `marquekey-root` itself never uses a key management service.

## Size limit

Marquekey caps the message it asks Google Cloud KMS to sign with an Ed25519 key at 64 KiB, because Google does not document a limit of its own for that algorithm. An edit that would make a signed document larger than that is refused with `document_too_large` and the reason `kms`. The next step is to reduce the document or move the key out of the key management service. Revocation lists of a few hundred entries fit.

If a route of an instance or a job has to sign a document over the limit, it answers `kms_message_too_large` (503). The key is not marked as failing, and the owner is told. PKCS#11 has no such limit.

## When the service does not answer

- A refresh answers without a new document (`changed: false`), so the instances keep the document they have and the grace covers a long outage.
- A new activation answers `kms_unavailable` (503). Try it again when the service is back.
- The owner is told, and the server waits `kms.failureBackoffSeconds` (30 seconds by default, from 0 to 600) before it tries a failing key again.
- If one of the two keys fails, the pair goes to the status `failing`. Losing either key leaves the root unable to sign, and the way out is to rotate to another root.
- The public key is cached for `kms.publicKeyCacheSeconds` (300 seconds by default, from 0 to 3600). Only the public keys are cached.

## Remove a key

`DELETE /v1/kms-keys/{id}` retires a pair of keys that no issuer or root uses. The key stays in the list with the status `retired` and no longer counts toward your key limit. A pair in use answers `kms_key_in_use`: rotate the issuer to another key, or back to the server with `POST /v1/products/{id}/modes/{mode}/issuers/rotate`, first.

## Errors

| Code | Meaning |
|---|---|
| `kms_key_wrong_algorithm` (422) | One of the keys has the wrong algorithm. Use an ML-DSA-65 key and an Ed25519 key |
| `kms_message_too_large` (503) | The document is larger than the service signs. Reduce the document or move the key out of the service |
| `kms_key_in_use` (409) | The keys already sign for an issuer or a root |
| `kms_unavailable` (503) | The service does not answer. The server keeps the current document and tries again |

## Next

- [Simple mode and chain mode](/guides/simple-mode-and-chain)
- [Issuer rotation and revocation](/guides/issuer-rotation-and-revocation)
- [High availability](/self-hosting/ha)
