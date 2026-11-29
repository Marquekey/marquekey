from __future__ import annotations

import json
import unittest
from pathlib import Path

from marquekey import CODE_INVALID_DOCUMENT, CODE_LICENSE_EXPIRED, CODE_REVOKED_ISSUER, CODE_UNKNOWN_PRODUCT, LicenseError, State, dev_root, verify_license
from marquekey.format import BundleOptions, verify_artifact_manifest_bundle

VECTORS = Path(__file__).resolve().parents[2] / "format" / "vectors" / "v1"


def vector_input(name: str) -> dict:
    return json.loads((VECTORS / f"{name}.json").read_text())["input"]


class Clock:
    def __init__(self, now: int) -> None:
        self.now = now

    def __call__(self) -> int:
        return self.now


def verify(name: str, clock: Clock, **overrides: object) -> object:
    source = vector_input(name)
    arguments = {
        "product": source["product"],
        "public_key": source["roots"],
        "instance": source.get("instance"),
        "memory": State.from_dict(source["state"]),
        "clock": clock,
        **overrides,
    }
    return verify_license(source["bundle"], **arguments)


class LicenseTest(unittest.TestCase):
    def test_a_valid_license_grants_its_features_and_limits(self) -> None:
        license = verify("valid/basic", Clock(1792310400))
        self.assertEqual(license.state, "valid")
        self.assertIsNone(license.reason)
        self.assertTrue(license.has("sso"))
        self.assertFalse(license.has("unlisted_feature"))
        self.assertEqual(license.limit("seats"), 25)
        self.assertIsNone(license.limit("projects"))
        self.assertEqual(license.claims.plan, "plan_01JB7P9Z3D")

    def test_the_license_follows_the_clock_through_grace_into_expired(self) -> None:
        clock = Clock(1792310400)
        license = verify("valid/basic", clock)
        clock.now = license.claims.exp
        self.assertEqual(license.state, "grace")
        self.assertTrue(license.has("sso"))
        clock.now = license.grace_until
        self.assertEqual(license.state, "expired")
        self.assertEqual(license.reason, CODE_LICENSE_EXPIRED)
        self.assertFalse(license.has("sso"))
        self.assertEqual(license.limit("seats"), 0)

    def test_the_memory_round_trips_and_marks_the_signed_iat(self) -> None:
        license = verify("valid/basic", Clock(1792310400))
        saved = license.memory.to_dict()
        self.assertEqual(saved["maxIatBySub"], {"lic_01JB7R1N8C": 1792310400})
        self.assertEqual(State.from_dict(json.loads(json.dumps(saved))), license.memory)

    def test_the_readme_flow_reloads_a_saved_bundle_with_the_clock_behind(self) -> None:
        source = vector_input("valid/basic")
        first = verify("valid/basic", Clock(1792310400))
        saved = State.from_dict(json.loads(json.dumps(first.memory.to_dict())))
        behind = Clock(1792310400 - 900)
        with self.assertRaises(LicenseError) as raised:
            verify_license(source["bundle"], product=source["product"], public_key=source["roots"], instance=source.get("instance"), memory=saved, clock=behind)
        self.assertEqual(raised.exception.code, "not_yet_valid")
        reloaded = verify_license(
            source["bundle"], product=source["product"], public_key=source["roots"], instance=source.get("instance"), memory=saved, installed=True, clock=behind
        )
        self.assertEqual(reloaded.state, "valid")
        self.assertTrue(reloaded.has("sso"))

    def test_the_package_verifies_an_artifact_manifest(self) -> None:
        source = vector_input("artifacts/valid")
        options = BundleOptions(product=source["product"], roots=source["roots"], now=source["now"])
        verification = verify_artifact_manifest_bundle(source["bundle"], options)
        self.assertEqual(verification.status, "valid")
        self.assertTrue(verification.manifest.files)

    def test_a_revoked_issuer_leaves_no_entitlements(self) -> None:
        license = verify("expired/issuer-revoked", Clock(1792310400))
        self.assertEqual(license.state, "expired")
        self.assertEqual(license.reason, CODE_REVOKED_ISSUER)
        self.assertEqual(license.features, ())
        self.assertEqual(license.limit("seats"), 0)

    def test_another_product_is_unknown_product(self) -> None:
        with self.assertRaises(LicenseError) as raised:
            verify("valid/basic", Clock(1792310400), product="prod_other")
        self.assertEqual(raised.exception.code, CODE_UNKNOWN_PRODUCT)

    def test_a_rejected_bundle_keeps_the_format_code_as_cause(self) -> None:
        with self.assertRaises(LicenseError) as raised:
            verify("errors/crit", Clock(1792310400))
        self.assertEqual((raised.exception.code, raised.exception.cause), (CODE_INVALID_DOCUMENT, "crit_present"))

    def test_the_default_entry_ignores_the_dev_root_and_the_dev_entry_accepts_it(self) -> None:
        source = vector_input("valid/dev-root")
        ignored = verify("valid/dev-root-ignored", Clock(1792310400), dev_public_key=vector_input("valid/dev-root-ignored")["devRoot"])
        self.assertIn("dev_root_ignored", ignored.warnings)
        with self.assertRaises(LicenseError):
            verify("valid/dev-root", Clock(1792310400), dev_public_key=source["devRoot"])
        accepted = dev_root.verify_license(
            source["bundle"],
            product=source["product"],
            public_key=source["roots"],
            dev_public_key=source["devRoot"],
            instance=source["instance"],
            clock=Clock(source["now"]),
        )
        self.assertEqual(accepted.state, "valid")


if __name__ == "__main__":
    unittest.main()
