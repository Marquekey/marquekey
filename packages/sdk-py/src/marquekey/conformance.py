from __future__ import annotations

import json
import sys
from typing import Any, BinaryIO

from .format import composite
from .format import verify as verifier
from .format.errors import INVALID_CONFIG, STATUS_EXPIRED, UNSUPPORTED_ALG, FormatError
from .format.grammar import TYP_ARTIFACT_MANIFEST, TYP_LICENSE
from .format.jsonparse import parse_json
from .format.keys import decode_base64url, encode_base64url, public_key_from_jwk
from .format.state import State, decode_revocations, input_counter

Outcome = dict[str, Any]

_MISSING: Any = object()


def _config_error() -> FormatError:
    return FormatError(INVALID_CONFIG)


def _text(source: dict[str, Any], name: str) -> str:
    value = source.get(name)
    return value if isinstance(value, str) else ""


def _texts(source: dict[str, Any], name: str, required: bool) -> list[str]:
    value = source.get(name, _MISSING)
    if value is _MISSING and not required:
        return []
    if not isinstance(value, list) or not all(isinstance(entry, str) for entry in value):
        raise _config_error()
    return value


def _flag(source: dict[str, Any], name: str) -> bool:
    value = source.get(name, False)
    if not isinstance(value, bool):
        raise _config_error()
    return value


def _bundle_options(source: dict[str, Any]) -> verifier.BundleOptions:
    instance = None
    if "instance" in source:
        instance = source["instance"]
        if not isinstance(instance, str) or instance == "":
            raise _config_error()
    dev_root = None
    if "devRoot" in source:
        dev_root = source["devRoot"] if isinstance(source["devRoot"], str) and source["devRoot"] != "" else "\x00"
    state = State()
    if source.get("state") is not None:
        state = State.from_dict(source["state"])
    return verifier.BundleOptions(
        product=_text(source, "product"),
        roots=_texts(source, "roots", required=True),
        now=input_counter(source.get("now")),
        dev_root=dev_root,
        instance=instance,
        revoked_issuers=_texts(source, "revokedIssuers", required=False),
        state=state,
        installed=_flag(source, "installed"),
        from_file=_flag(source, "fromFile"),
    )


def _status_outcome(verification: verifier.Verification, entitlements: Outcome) -> Outcome:
    result: Outcome = {
        "result": verification.status,
        "graceUntil": verification.grace_until,
        "warnings": sorted(verification.warnings),
        "state": verification.state.to_dict(),
    }
    if verification.status == STATUS_EXPIRED:
        result["reason"] = verification.reason
    result.update(entitlements)
    return result


def _bundle_outcome(source: dict[str, Any], dev_root_honored: bool) -> Outcome:
    options = _bundle_options(source)
    bundle = _text(source, "bundle")
    leaf_typ = _text(source, "leafTyp")
    if leaf_typ == TYP_LICENSE:
        license = verifier.verify_license_bundle(bundle, options, dev_root_honored)
        return _status_outcome(
            license,
            {
                "features": sorted(license.features),
                "limits": license.limits,
                "plan": license.license.plan,
                "sub": license.license.sub,
                "exp": license.license.exp,
            },
        )
    if leaf_typ == TYP_ARTIFACT_MANIFEST:
        manifest = verifier.verify_artifact_manifest_bundle(bundle, options, dev_root_honored)
        return _status_outcome(
            manifest,
            {"features": None, "limits": None, "plan": None, "sub": manifest.manifest.sub, "exp": manifest.manifest.exp},
        )
    raise _config_error()


def _revocation_outcome(source: dict[str, Any], dev_root_honored: bool) -> Outcome:
    token = source.get("token")
    if not isinstance(token, str):
        raise _config_error()
    roots = _texts(source, "roots", required=True)
    revocations = {}
    if source.get("state") is not None:
        state = source["state"]
        if not isinstance(state, dict):
            raise _config_error()
        revocations = decode_revocations(state.get("revocations", {}))
    verified = verifier.verify_revocation_list(token, _text(source, "product"), roots, _text(source, "mod"), revocations)
    return {
        "result": "ok",
        "revoked": sorted(verified.revoked),
        "warnings": sorted(verified.warnings),
        "state": {"revocations": {kid: {"seq": stored.seq, "token": stored.token} for kid, stored in verified.revocations.items()}},
    }


def _composite_outcome(source: dict[str, Any], dev_root_honored: bool) -> Outcome:
    if source.get("alg") != composite.ALGORITHM:
        raise FormatError(UNSUPPORTED_ALG)
    public_key = public_key_from_jwk(parse_json(json.dumps(source.get("jwk")).encode()))
    message = decode_base64url(_text(source, "message"))
    composite.verify(encode_base64url(public_key), _text(source, "domain"), message, _text(source, "signature"))
    return {"result": "valid"}


_HANDLERS = {"bundle": _bundle_outcome, "revocation": _revocation_outcome, "composite": _composite_outcome}


def _error_outcome(error: Exception) -> Outcome:
    if not isinstance(error, FormatError):
        return {"result": "crash", "message": str(error)}
    failure: Outcome = {"result": "error", "code": error.code}
    if error.cause is not None:
        failure["cause"] = error.cause
    return failure


def outcome_of(kind: str, source: Any, dev_root_honored: bool) -> Outcome:
    handler = _HANDLERS.get(kind)
    if handler is None or not isinstance(source, dict):
        return _error_outcome(_config_error())
    try:
        return handler(source, dev_root_honored)
    except Exception as error:
        return _error_outcome(error)


def answer(line: str, dev_root_honored: bool) -> str:
    try:
        request = json.loads(line)
    except ValueError:
        request = None
    if not isinstance(request, dict):
        return json.dumps(_error_outcome(_config_error()), separators=(",", ":"))
    kind = request.get("kind")
    body = outcome_of(kind if isinstance(kind, str) else "", request.get("input"), dev_root_honored)
    reply = {"id": request["id"], **body} if "id" in request else body
    return json.dumps(reply, separators=(",", ":"))


def serve(stdin: BinaryIO, stdout: BinaryIO, dev_root_honored: bool) -> None:
    while True:
        line = stdin.readline()
        if line.strip(b" \t\r\n"):
            text = line.removesuffix(b"\n").removesuffix(b"\r").decode("utf-8", "replace")
            stdout.write(answer(text, dev_root_honored).encode("ascii") + b"\n")
            stdout.flush()
        if not line:
            return


def main() -> None:
    serve(sys.stdin.buffer, sys.stdout.buffer, dev_root_honored=False)


def main_dev_root() -> None:
    serve(sys.stdin.buffer, sys.stdout.buffer, dev_root_honored=True)
