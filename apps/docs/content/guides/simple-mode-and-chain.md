---
title: Simple mode and chain mode
description: Where the root key of a product lives, how simple mode differs from chain mode and how to move between them.
---

Every license is signed by an issuer key. The issuer carries a certificate signed by the root of the product. Your app trusts the root, identified by the public key `mk_pub_<mode>_...`.

## Simple mode

The server generates the root and keeps it encrypted next to the issuer keys. Rotating or renewing the issuer is one click, and the certificate renews itself before it expires, so a forgotten renewal never leaves your customers without a license. Download the backup of the root (a `.mkroot` file) and keep it with your recovery key.

## Chain mode

The root lives offline, in the `marquekey-root` tool on a machine you control. The server holds only the issuer. You sign certificates and revocation lists offline and upload the result. A stolen server cannot mint a new issuer.

## Move from simple to chain

1. Download the `.mkroot` backup.
2. Import it into `marquekey-root`.
3. Switch the product to chain. The server deletes its copy of the root.

The public key is the same, so the apps you already shipped keep working. Switching needs a signed-in owner session with reauthentication.

## The `.mkroot` file

The `.mkroot` file is the backup of the root of one product and one mode. It holds the seeds of the root key, the public key, the list of revoked issuers and the thumbprint of every issuer, all signed by the root itself. Treat it as a secret: whoever has it can sign certificates for your product.

| Field | What it holds |
|---|---|
| `v` | The version of the file, `1`. |
| `vendor`, `product`, `mode` | The product the root belongs to and whether it is test or live. |
| `kid` | The 43-character thumbprint of the root key (RFC 7638). |
| `publicKey` | The public key of the root, `mk_pub_live_...` or `mk_pub_test_...`, 2658 characters. |
| `privateKey` | The 86-character seed of the root key, a hybrid `mldsa65-ed25519` key (ML-DSA-65 and Ed25519). See [Post-quantum cryptography](/security/post-quantum). |
| `revocation` | The revocation state of the root. |
| `subs`, `subKeys` | The issuers of the root. `subKeys` maps each issuer id to its 43-character thumbprint. |
| `sig` | A hybrid signature of the file, in the domain `root-file:v1`. |

When you import a file, whether in the dashboard, with the API, when you restore a product or in `marquekey-root`, Marquekey derives the public key from the seeds. The derived key must equal `publicKey`, and `kid` must be its thumbprint. A file that fails either check, or whose signature does not verify, is rejected with `invalid_root_file`. A file edited by hand, or cut short by a transfer, fails here and never replaces a good root.

### Size

A typical file is about 8 KB. The largest possible one, with 10,000 issuers and 500 revocations, is about 1.2 MB, and the format caps it at 1,265,863 bytes. The import and chain routes accept up to about 1.28 MB. `POST /v1/products/restore` takes two files, test and live, and accepts up to about 2.5 MB. The offline `marquekey-root` imports the largest file.

### Issuers

The issuers you create in `marquekey-root` for distribution use hybrid keys too, so certificates and licenses they sign carry the same post-quantum protection as the root.

## Which to pick

Start with simple mode. Move to chain when your customers or your own policy ask for a root that no server can reach. Test and live have separate roots in both modes. See [Test and live mode](/guides/test-and-live).
