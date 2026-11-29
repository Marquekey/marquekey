from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

from marquekey import LicenseError, State, verify_license
from marquekey.conformance import answer
from marquekey.format import composite
from marquekey.format.errors import BAD_SIGNATURE, CAUSE_RUNTIME_WITHOUT_MLDSA, INVALID_CONFIG, MALFORMED, FormatError
from marquekey.format.keys import GROUP_ORDER, decode_base64url, decode_public_key, encode_base64url

VECTORS = Path(__file__).resolve().parents[2] / "format" / "vectors" / "v1"
PROBES = Path(__file__).resolve().parents[2] / "format" / "conformance" / "fixtures" / "adapter-probes.json"
RFC8032_TEST_1_PUBLIC_KEY = bytes.fromhex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")


def load_vectors() -> list[dict]:
    index = json.loads((VECTORS / "index.json").read_text())
    files = [entry["file"] for entry in index["vectors"] if entry["kind"] == "composite"]
    return [json.loads((VECTORS / file).read_text()) for file in files]


def outcome(vector: dict) -> str:
    source = vector["input"]
    try:
        composite.verify(source["jwk"]["pub"], source["domain"], decode_base64url(source["message"]), source["signature"])
    except FormatError as error:
        return error.code
    return "valid"


def valid_vector() -> dict:
    return next(vector for vector in load_vectors() if vector["id"] == "composite/valid-jws-v1")


def with_input(vector: dict, **changes: str) -> dict:
    return {**vector, "input": {**vector["input"], **changes}}


def with_public_key(vector: dict, public_key: bytes) -> dict:
    return with_input(vector, jwk={**vector["input"]["jwk"], "pub": encode_base64url(public_key)})


class CompositeTest(unittest.TestCase):
    def test_there_is_a_valid_vector_in_every_domain(self) -> None:
        valid = {vector["input"]["domain"] for vector in load_vectors() if vector["expected"] == {"result": "valid"}}
        self.assertEqual(valid, set(composite.DOMAINS))

    def test_an_unknown_domain_is_invalid_config(self) -> None:
        self.assertEqual(outcome(with_input(valid_vector(), domain="jws:v2")), INVALID_CONFIG)

    def test_a_padded_signature_is_malformed(self) -> None:
        self.assertEqual(outcome(with_input(valid_vector(), signature=valid_vector()["input"]["signature"] + "=")), MALFORMED)

    def test_a_small_order_ed25519_half_is_bad_signature(self) -> None:
        vector = valid_vector()
        public_key = decode_base64url(vector["input"]["jwk"]["pub"])
        small_order = public_key[: composite.MLDSA65_PUBLIC_KEY_BYTES] + bytes([1]) + bytes(31)
        self.assertEqual(outcome(with_public_key(vector, small_order)), BAD_SIGNATURE)

    def test_a_non_canonical_s_is_bad_signature(self) -> None:
        vector = valid_vector()
        signature = decode_base64url(vector["input"]["signature"])
        s_offset = composite.MLDSA65_SIGNATURE_BYTES + 32
        s = int.from_bytes(signature[s_offset:], "little") + GROUP_ORDER
        tampered = signature[:s_offset] + s.to_bytes(32, "little")
        self.assertEqual(outcome(with_input(vector, signature=encode_base64url(tampered))), BAD_SIGNATURE)

    def test_the_ed25519_half_is_verified_even_when_the_mldsa_half_fails(self) -> None:
        vector = valid_vector()
        with (
            mock.patch.object(composite, "verify_mldsa65", return_value=False) as mldsa_half,
            mock.patch.object(composite, "verify_ed25519", wraps=composite.verify_ed25519) as ed25519_half,
        ):
            self.assertEqual(outcome(vector), BAD_SIGNATURE)
        self.assertEqual(mldsa_half.call_count, 1)
        self.assertEqual(ed25519_half.call_count, 1)

    def test_a_pasted_root_of_ed25519_length_or_one_character_off_is_invalid_config(self) -> None:
        body = valid_vector()["input"]["jwk"]["pub"]
        self.assertEqual(decode_public_key(f"mk_pub_live_{body}").mode, "live")
        for text in (
            f"mk_pub_live_{encode_base64url(RFC8032_TEST_1_PUBLIC_KEY)}",
            f"mk_pub_live_{body[1:]}",
            f"mk_pub_live_{body[:-1]}",
            f"mk_pub_live_{body}A",
            f"mk_pub_live_{body}AA",
            f"mk_pub_live_{body}=",
        ):
            with self.subTest(length=len(text)), self.assertRaises(FormatError) as raised:
                decode_public_key(text)
            self.assertEqual(raised.exception.code, INVALID_CONFIG)

    def test_the_composite_probes_answer_like_the_typescript_and_go_adapters(self) -> None:
        probes = [probe for probe in json.loads(PROBES.read_text()) if probe["name"].startswith("composite-")]
        self.assertGreater(len(probes), 5)
        for probe in probes:
            with self.subTest(probe["name"]):
                self.assertEqual(json.loads(answer(probe["line"], dev_root_honored=False)), probe["reply"])

    def test_without_mldsa_a_stored_document_keeps_its_state_and_is_not_rejected(self) -> None:
        source = json.loads((VECTORS / "valid" / "basic.json").read_text())["input"]
        memory = State.from_dict(source["state"])
        before = memory.to_dict()
        arguments = {"product": source["product"], "public_key": source["roots"], "memory": memory, "clock": lambda: 1792310400}
        composite._mldsa65_public_key_class.cache_clear()
        try:
            with mock.patch.dict(sys.modules, {"cryptography.hazmat.primitives.asymmetric.mldsa": None}), self.assertRaises(LicenseError) as raised:
                verify_license(source["bundle"], **arguments)
            self.assertEqual((raised.exception.code, raised.exception.cause), (INVALID_CONFIG, CAUSE_RUNTIME_WITHOUT_MLDSA))
            self.assertEqual(memory.to_dict(), before)
        finally:
            composite._mldsa65_public_key_class.cache_clear()
        self.assertEqual(verify_license(source["bundle"], **arguments).state, "valid")

    def test_a_cryptography_without_mldsa_is_invalid_config(self) -> None:
        composite._mldsa65_public_key_class.cache_clear()
        try:
            with mock.patch.dict(sys.modules, {"cryptography.hazmat.primitives.asymmetric.mldsa": None}), self.assertRaises(FormatError) as raised:
                source = valid_vector()["input"]
                composite.verify(source["jwk"]["pub"], composite.DOMAIN_JWS, b"", source["signature"])
            self.assertEqual(raised.exception.code, INVALID_CONFIG)
            self.assertEqual(raised.exception.cause, CAUSE_RUNTIME_WITHOUT_MLDSA)
        finally:
            composite._mldsa65_public_key_class.cache_clear()
        composite.check_runtime()


if __name__ == "__main__":
    unittest.main()
