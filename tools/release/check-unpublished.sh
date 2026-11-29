#!/usr/bin/env bash
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: check-unpublished.sh <image:tag>..." >&2; exit 2; }

status=0
for image in "$@"; do
  if output=$(docker buildx imagetools inspect "$image" 2>&1); then
    echo "::error::$image is already published: a signed release is never replaced; cut a new version" >&2
    status=1
  elif grep -qE ': not found$|MANIFEST_UNKNOWN|manifest unknown' <<<"$output"; then
    echo "check-unpublished: $image is not published yet"
  elif grep -qE 'NAME_UNKNOWN|name unknown|repository does not exist' <<<"$output" ||
    { [[ $image == ghcr.io/* ]] && grep -qE '(^|: )denied(: |$)' <<<"$output"; }; then
    echo "check-unpublished: the repository of $image does not exist yet"
  else
    echo "::error::cannot tell whether $image is published: $(tail -n 1 <<<"$output")" >&2
    status=1
  fi
done
exit "$status"
