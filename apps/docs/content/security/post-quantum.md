---
title: Post-quantum cryptography
description: What Marquekey protects against a future quantum computer, which algorithm guards each secret and signature, and what still depends on third parties.
---

A quantum computer large enough to break today's public-key cryptography does not exist yet, but data copied today can be opened later. Marquekey uses post-quantum algorithms for every signature and every encryption to a public key it controls, and it says here what it cannot change yet.

## What protects what

| What | Algorithm | What it protects |
|---|---|---|
| Signatures of licenses, certificates, revocation lists, requests, signed headers, root files and relay batches | `mldsa65-ed25519`: ML-DSA-65 (FIPS 204) and Ed25519 together | A license cannot be forged, and a request cannot be signed in the name of an instance, even by someone with a quantum computer. |
| Encryption to a public key: the backups of the instance and the exports of cloud data | Hybrid age: ML-KEM-768 with X25519 (recipients start with `age1pq1`, keys with `AGE-SECRET-KEY-PQ-1`) | A backup or an export copied today stays closed to a later quantum computer. |
| Secrets stored in the database | `SecretBox`, AES-256-GCM | Symmetric encryption with a 256-bit key. A quantum computer halves its strength at most, which still leaves 128 bits. It needs no change. |
| Hashes and message authentication: webhook signatures, sessions, tokens, license keys, API keys | SHA-256 and HMAC-SHA-256 | Same reason: symmetric, nothing to change. |
| Key exchange of TLS | `X25519MLKEM768` offered first, then `X25519` and `secp256r1` | What your customers' apps and your browser send to the server is not recorded today to be read later. |

### The signature

A signature is valid only when both halves verify, over the same message. Someone who breaks Ed25519 with a quantum computer cannot sign, and neither can someone who finds a flaw in ML-DSA-65. The public key you paste into your app is therefore longer: `mk_pub_live_` plus 2646 characters. Keep it in an environment variable or a file. The [format specification](/format/spec) defines the algorithm, the sizes and the domains.

### Encryption to a public key

The recovery key and the recipient of the exports are age keys of the hybrid kind. To open a backup by hand you need age 1.3 or later, the first release that reads them. See [Backups and the recovery key](/self-hosting/install#backups-and-the-recovery-key). A key that starts with `AGE-SECRET-KEY-1` is rejected.

### TLS

The Caddy of the installer offers `X25519MLKEM768` first and keeps the classic groups, because browsers and clients of third parties may not have the hybrid one. The SDK, the CLI and the relay negotiate it when the runtime supports it: Node 26, Bun 1.4.5 and Go 1.27 against a server with OpenSSL 3.5 do. Nothing warns or fails when it falls back to a classic group.

## The one secret with another cipher

The recovery codes of two-factor authentication are stored with `SecretBox`. The secret of the authenticator app (TOTP) is the only value that is not: the authentication library seals it with XChaCha20-Poly1305. It is a symmetric cipher with a 256-bit key, so it has no post-quantum weakness, and it is listed here because it is the single exception to "everything is stored with `SecretBox`".

## What you need to run the SDK

The SDK verifies ML-DSA-65 in your customer's runtime, so that runtime must have it.

| Runtime | Works from |
|---|---|
| Node | 24.7, with the Node of nodejs.org or a build that links OpenSSL 3.5 or later |
| Bun | 1.4.5 |
| Deno | 2.9.9 |
| Browsers | Every browser: those with ML-DSA-65 in WebCrypto use it and the others use a JavaScript implementation |
| Go | 1.27, built without `GOFIPS140=v1.0.0` |
| Python (verification only) | `cryptography` 48 |

In any other runtime the SDK fails at load with `invalid_config` and the cause `runtime_without_mldsa`. It is never reported as a network error, and a license that is already stored is left untouched. See [`invalid_config`](/errors/invalid_config). If your product runs on your customer's runtime, pin the runtime in your package or ship it with the product.

## Blocked by third parties

These items depend on someone else. Until they change, the table says what protects you and when we look again.

| Item | Depends on | Meanwhile | When we review it |
|---|---|---|---|
| Signatures of releases, images, the installer, the CLI, the relay and the provenance of npm packages | Sigstore: cosign, Fulcio and Rekor do not sign with ML-DSA | Sigstore signs with ECDSA, the installer pins SHA-256 digests, and TLS uses the hybrid key exchange where it can | When Sigstore signs with ML-DSA |
| Public TLS certificates | Let's Encrypt and the CA/Browser Forum | ECDSA P-384 keys; the hybrid key exchange protects confidentiality, though not the authenticity of the certificate | When Let's Encrypt issues post-quantum certificates in production |
| Key management services and HSMs without ML-DSA-65 | The provider: each key management service and each HSM | Keep the keys on the server, or use the chain mode with the root kept offline | With each release of the provider |
| Verification in browsers without ML-DSA in WebCrypto | The browsers | A JavaScript implementation, `@noble/post-quantum`, in the browser build | When browsers ship it |
| Go in FIPS 140-3 mode (`GOFIPS140=v1.0.0`) | The FIPS module of Go, which does not include ML-DSA | `invalid_config` with `runtime_without_mldsa`; build without that setting | When a validated FIPS module of Go includes ML-DSA |
| Node linked to a system OpenSSL older than 3.5 | The Linux distribution | `invalid_config` with `runtime_without_mldsa`; use the official Node | When the LTS distributions ship OpenSSL 3.5 |
| The Python SDK on systems with OpenSSL older than 3.5 | The Linux distribution | Signatures: the wheels of `cryptography` bring their own OpenSSL. Key exchange: classic | When the LTS distributions ship OpenSSL 3.5 |
| Outgoing TLS to third parties: Stripe, SMTP, S3, HubSpot and the webhook endpoints you configure | Each third party | The clients of Marquekey already offer the hybrid group | Nothing to do |
| Passkeys, single sign-on and social login | FIDO and the identity providers | No change | When FIDO and the identity providers offer ML-DSA |
| A proxy of yours that inspects TLS in front of the server | The proxy | It negotiates the classic groups, with no warning | Nothing to do on our side; check your proxy |

## Related

- [Format specification](/format/spec)
- [Install](/self-hosting/install)
- [High availability](/self-hosting/ha)
- [Domains and TLS](/selling/domains-and-tls)
