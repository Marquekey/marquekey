#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: sign-image.sh --identity <regexp> --exact-identity <identity of this run> --issuer <url> --reject <identity>... --platforms <os/arch,...> <image@sha256:...>..." >&2
  exit 2
}

identity=""
exact=""
issuer=""
platforms=""
rejected=()
images=()
while [ $# -gt 0 ]; do
  case "$1" in
    --identity) identity=${2:?}; shift 2 ;;
    --exact-identity) exact=${2:?}; shift 2 ;;
    --issuer) issuer=${2:?}; shift 2 ;;
    --reject) rejected+=("${2:?}"); shift 2 ;;
    --platforms) platforms=${2:?}; shift 2 ;;
    -h | --help) usage ;;
    -*) echo "sign-image: unknown argument $1" >&2; usage ;;
    *) images+=("$1"); shift ;;
  esac
done
[ -n "$identity" ] && [ -n "$exact" ] && [ -n "$issuer" ] && [ -n "$platforms" ] && [ "${#rejected[@]}" -gt 0 ] &&
  [ "${#images[@]}" -gt 0 ] || usage

fail() {
  echo "::error::sign-image: $*" >&2
  exit 1
}

[[ $exact =~ $identity ]] || fail "the identity of this run $exact does not match the pinned identity $identity"
for other in "${rejected[@]}"; do
  if [[ $other =~ $identity ]]; then
    fail "the pinned identity $identity also accepts $other"
  fi
done

for image in "${images[@]}"; do
  [[ $image =~ ^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+@sha256:[0-9a-f]{64}$ ]] || fail "$image is not an image reference by digest"
done

for image in "${images[@]}"; do
  sbom=$(docker buildx imagetools inspect "$image" --format '{{json .SBOM}}') || fail "cannot read the SBOM of $image"
  provenance=$(docker buildx imagetools inspect "$image" --format '{{json .Provenance}}') || fail "cannot read the provenance of $image"
  for platform in ${platforms//,/ }; do
    jq -e --arg p "$platform" '.[$p].SPDX.spdxVersion // empty | startswith("SPDX-")' <<<"$sbom" >/dev/null ||
      fail "$image has no SPDX SBOM for $platform"
    jq -e --arg p "$platform" '.[$p].SLSA // empty | type == "object"' <<<"$provenance" >/dev/null ||
      fail "$image has no provenance for $platform"
  done
  echo "sign-image: $image carries an SPDX SBOM and provenance for $platforms"
done

for image in "${images[@]}"; do
  cosign sign --yes "$image"
done

for image in "${images[@]}"; do
  cosign verify --certificate-identity-regexp "$identity" --certificate-oidc-issuer "$issuer" "$image" >/dev/null ||
    fail "$image does not verify with the identity the installer pins"
  cosign verify --certificate-identity "$exact" --certificate-oidc-issuer "$issuer" "$image" >/dev/null ||
    fail "$image does not verify with the exact identity of this run $exact"
  for other in "${rejected[@]}"; do
    if cosign verify --certificate-identity "$other" --certificate-oidc-issuer "$issuer" "$image" >/dev/null 2>&1; then
      fail "$image verifies with the identity $other: the signature does not pin the workflow"
    fi
  done
  echo "sign-image: $image verifies with $identity and $exact, and is rejected with ${rejected[*]}"
done
