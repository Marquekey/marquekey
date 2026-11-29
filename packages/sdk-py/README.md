# marquekey (Python)

Offline verification of Marquekey signed licenses: it checks an `mkb1` bundle (issuer certificate, license and optional revocation list) against the root public keys you embed, with no network calls. Activation and refresh are not part of this package.

```python
from marquekey import State, verify_license

license = verify_license(
    new_bundle_text,
    product="prod_01JB7P9K2A",
    public_key="mk_pub_live_...",
    instance=instance_thumbprint,
)
save(new_bundle_text, license.memory.to_dict())

license = verify_license(
    saved_bundle_text,
    product="prod_01JB7P9K2A",
    public_key="mk_pub_live_...",
    instance=instance_thumbprint,
    memory=State.from_dict(saved_memory),
    installed=True,
)
license.state
license.has("sso")
license.limit("seats")
save(saved_bundle_text, license.memory.to_dict())
```

- Verify a bundle you just received without `installed` (with the saved `memory` when it replaces a stored one). When you read back a bundle you already accepted and stored, pass `installed=True` (it needs `instance`, else `invalid_config`): it skips `nbf` and `stale_document`, so a machine clock that moves back a few minutes (an NTP correction at boot) does not reject a license that was already valid.
- `state` is `valid`, `grace` or `expired`, evaluated with the clock you pass (`clock`, seconds); `reason` says why a license is expired (`license_expired`, `revoked_issuer`, `clock_rollback`).
- `has(feature)` is true only while the license is `valid` or in `grace`.
- `limit(key)` returns the limit, `None` when the license does not cap it, and `0` when the license is not usable.
- `memory` is the verifier state to keep between runs (highest signed `iat`, revocation lists, recent requests). Load it back with `State.from_dict` and save it again after every verification.
- A rejected bundle raises `LicenseError` with the SDK `code` (`invalid_document`, `unknown_product`, `mode_mismatch`, `instance_mismatch`, `not_yet_valid`, `invalid_config`) and the format `cause`.
- Leave `from_file` off: with it, a bundle that carries `req` must answer a request listed in `memory` (`recent_reqs`) or it fails with `instance_mismatch` (`request_mismatch`), and this package does not create activation or refresh requests to list there.

The default entry point ignores `dev_public_key` and reports the `dev_root_ignored` warning. Only development code imports `marquekey.dev_root.verify_license`, which accepts the development root of `marquekey dev`; never ship that import or the development key in a release.

## Artifact manifests

`marquekey.format.verify_artifact_manifest_bundle(bundle, BundleOptions(product=..., roots=[...], now=...))` verifies a signed artifact manifest (`artifact-manifest+jwt`) offline with the same roots. The result has `status`, `reason`, `state` and `manifest`, whose `files` list each `path`, `size` and `sha256`; compare a downloaded file with its entry before installing it. A rejected manifest raises `FormatError` with the format `code`.

## Conformance

`marquekey-conformance` reads the format test vectors as JSON Lines on stdin and answers on stdout; `marquekey-conformance-dev-root` is the same adapter with the development root accepted. Run them with `marquekey conformance --categories valid,grace,expired,errors,revocation,artifacts,composite -- marquekey-conformance --dev-root-command marquekey-conformance-dev-root`.

## License

Apache 2.0.
