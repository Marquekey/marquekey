#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

module="$root/packages/sdk-go/format"
vectors="$(cd "${1:-$root/packages/format/vectors/v1}" && pwd)"
(
  cd "$module"
  go build -o "$out/format-verify" ./cmd/format-verify
  go build -tags marquekeydev -o "$out/format-verify-dev" ./cmd/format-verify
  go build -o "$out/format-conformance" ./cmd/format-conformance
)

ts_runner=(bun "$root/packages/format/conformance/cli.ts" --vectors "$vectors")
go_runner=("$out/format-conformance" --vectors "$vectors")
go_verifier=("$out/format-verify" --dev-root-command "$out/format-verify-dev")
ts_verifier=(bun "$root/packages/format/bin/format-verify-cli.ts" --dev-root-command bun --conditions=marquekey-dev-root "$root/packages/format/bin/format-verify-cli.ts")

status=0

run() {
  local name="$1"
  shift
  set +e
  "$@" >"$out/$name.txt"
  echo $? >"$out/$name.code"
  set -e
  printf '%-24s exit %s  %s\n' "$name" "$(cat "$out/$name.code")" "$(tail -n 1 "$out/$name.txt")"
  if [ "$(cat "$out/$name.code")" != 0 ]; then
    status=1
  fi
}

same() {
  if cmp -s "$out/$1.txt" "$out/$2.txt" && cmp -s "$out/$1.code" "$out/$2.code"; then
    echo "identical reports: $1 = $2"
  else
    echo "different reports: $1 != $2"
    diff "$out/$1.txt" "$out/$2.txt" || true
    status=1
  fi
}

run ts-runner-go-verifier "${ts_runner[@]}" "${go_verifier[@]}"
run go-runner-go-verifier "${go_runner[@]}" "${go_verifier[@]}"
run go-runner-ts-verifier "${go_runner[@]}" "${ts_verifier[@]}"
run ts-runner-ts-verifier "${ts_runner[@]}" "${ts_verifier[@]}"
same ts-runner-go-verifier go-runner-go-verifier
same ts-runner-ts-verifier go-runner-ts-verifier

exit "$status"
