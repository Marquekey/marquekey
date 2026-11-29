from __future__ import annotations

from collections.abc import Callable, Sequence

from .format.state import State
from .license import License, system_clock, verify_license_with


def verify_license(
    bundle: str,
    *,
    product: str,
    public_key: str | Sequence[str],
    dev_public_key: str,
    revoked_issuers: Sequence[str] = (),
    instance: str | None = None,
    memory: State | None = None,
    installed: bool = False,
    from_file: bool = False,
    clock: Callable[[], int] = system_clock,
) -> License:
    return verify_license_with(
        bundle,
        product=product,
        public_key=public_key,
        dev_public_key=dev_public_key,
        revoked_issuers=revoked_issuers,
        instance=instance,
        memory=memory,
        installed=installed,
        from_file=from_file,
        clock=clock,
        dev_root_honored=True,
    )
