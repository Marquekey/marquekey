from __future__ import annotations

import json
import unittest
from pathlib import Path

from marquekey.conformance import answer

VECTORS = Path(__file__).resolve().parents[2] / "format" / "vectors" / "v1"
VERIFY_CATEGORIES = ("valid", "grace", "expired", "errors", "revocation", "artifacts", "composite")


def load_vectors() -> list[dict]:
    index = json.loads((VECTORS / "index.json").read_text())
    selected = [entry for entry in index["vectors"] if entry["category"] in VERIFY_CATEGORIES]
    return [{**json.loads((VECTORS / entry["file"]).read_text()), "build": entry.get("build")} for entry in selected]


class VectorsTest(unittest.TestCase):
    def test_every_verify_vector_answers_exactly_what_it_expects(self) -> None:
        vectors = load_vectors()
        self.assertGreater(len(vectors), 150)
        for vector in vectors:
            with self.subTest(vector["id"]):
                line = json.dumps({"id": vector["id"], "kind": vector["kind"], "input": vector["input"]})
                reply = json.loads(answer(line, dev_root_honored=vector["build"] == "dev-root"))
                self.assertEqual(reply, {"id": vector["id"], **vector["expected"]})

    def test_dev_root_vectors_fail_with_the_default_build(self) -> None:
        dev_vectors = [vector for vector in load_vectors() if vector["build"] == "dev-root"]
        self.assertGreater(len(dev_vectors), 0)
        for vector in dev_vectors:
            with self.subTest(vector["id"]):
                line = json.dumps({"id": vector["id"], "kind": vector["kind"], "input": vector["input"]})
                reply = json.loads(answer(line, dev_root_honored=False))
                self.assertNotEqual(reply, {"id": vector["id"], **vector["expected"]})

    def test_a_line_that_is_not_a_request_is_invalid_config(self) -> None:
        self.assertEqual(json.loads(answer("[1]", dev_root_honored=False)), {"result": "error", "code": "invalid_config"})
        unknown_kind = json.loads(answer('{"id":"x","kind":"qr","input":{}}', dev_root_honored=False))
        self.assertEqual(unknown_kind, {"id": "x", "result": "error", "code": "invalid_config"})


if __name__ == "__main__":
    unittest.main()
