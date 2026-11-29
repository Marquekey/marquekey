#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: sign-blob.sh --identity <exact identity of this run> --issuer <url> <file>..." >&2
  exit 2
}

identity=""
issuer=""
files=()
while [ $# -gt 0 ]; do
  case "$1" in
    --identity) identity=${2:?}; shift 2 ;;
    --issuer) issuer=${2:?}; shift 2 ;;
    -h | --help) usage ;;
    -*) echo "sign-blob: unknown argument $1" >&2; usage ;;
    *) files+=("$1"); shift ;;
  esac
done
[ -n "$identity" ] && [ -n "$issuer" ] && [ "${#files[@]}" -gt 0 ] || usage

for file in "${files[@]}"; do
  [ -f "$file" ] || { echo "::error::sign-blob: $file does not exist" >&2; exit 1; }
  cosign sign-blob --yes --bundle "$file.sigstore.json" "$file"
  cosign verify-blob --bundle "$file.sigstore.json" --certificate-identity "$identity" \
    --certificate-oidc-issuer "$issuer" "$file" ||
    { echo "::error::sign-blob: $file does not verify with $identity" >&2; exit 1; }
done
