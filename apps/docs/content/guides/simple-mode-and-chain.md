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

## Which to pick

Start with simple mode. Move to chain when your customers or your own policy ask for a root that no server can reach. Test and live have separate roots in both modes. See [Test and live mode](/guides/test-and-live).
