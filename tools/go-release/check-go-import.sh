#!/usr/bin/env bash
set -euo pipefail
export GOTOOLCHAIN=local
HERE=$(cd "$(dirname "$0")" && pwd)
SOURCE=${1:?source checkout}
WORK=${2:?scratch directory}
PORT=${PORT:-18765}
UPSTREAM=${UPSTREAM:-}
VERSION=${VERSION:-v1.0.0}
REPOSITORY_URL=${REPOSITORY_URL:-https://github.com/marquekey/marquekey}
rm -rf "$WORK"
mkdir -p "$WORK"
git clone -q --no-hardlinks "$SOURCE" "$WORK/repo"
cd "$WORK/repo"
git config user.email check@example.invalid
git config user.name check
printf 'module marquekey.com/go/format\n\ngo 1.25\n' >packages/sdk-go/format/go.mod
printf 'module marquekey.com/go\n\ngo 1.25\n\nrequire marquekey.com/go/format %s\n' "$VERSION" >packages/sdk-go/go.mod
git commit -qam "release candidate go.mod"
git tag "packages/sdk-go/$VERSION"
git tag "packages/sdk-go/format/$VERSION"
git daemon --base-path="$WORK" --export-all --reuseaddr --listen=127.0.0.1 --port=$((PORT + 1)) "$WORK" 2>"$WORK/git-daemon.log" &
DAEMON=$!
bun "$HERE/vanity-proxy.ts" "$PORT" "git://127.0.0.1:$((PORT + 1))/repo" ${UPSTREAM:+"$UPSTREAM"} >"$WORK/proxy.log" 2>&1 &
PROXY=$!
trap 'kill $DAEMON $PROXY 2>/dev/null || true' EXIT
for _ in $(seq 1 50); do
  curl -fs -H 'Host: marquekey.com' "http://127.0.0.1:$PORT/go?go-get=1" >"$WORK/meta.html" && break
  sleep 0.2
done
grep -q '<meta name="go-import" content="marquekey.com/go git [^ ]* packages/sdk-go">' "$WORK/meta.html"
if [ -n "$UPSTREAM" ]; then
  grep -qF "<meta name=\"go-import\" content=\"marquekey.com/go git $REPOSITORY_URL packages/sdk-go\">" "$WORK/meta.html"
  curl -fs -H 'Host: marquekey.com' "http://127.0.0.1:$PORT/go/format?go-get=1" |
    grep -qF "<meta name=\"go-import\" content=\"marquekey.com/go/format git $REPOSITORY_URL packages/sdk-go/format\">"
  printf '[url "git://127.0.0.1:%s/repo"]\n\tinsteadOf = %s\n' "$((PORT + 1))" "$REPOSITORY_URL" >"$WORK/gitconfig"
  export GIT_CONFIG_GLOBAL="$WORK/gitconfig" GIT_CONFIG_NOSYSTEM=1
fi
mkdir -p "$WORK/consumer"
cd "$WORK/consumer"
printf 'module example.invalid/consumer\n\ngo 1.25\n' >go.mod
cat >main.go <<'GO'
package main

import (
	"fmt"

	marquekey "marquekey.com/go"
	"marquekey.com/go/format"
)

func main() {
	fmt.Println(marquekey.MemoryStorage() != nil, marquekey.State(""), format.ErrUnsupportedVersion)
}
GO
export HTTP_PROXY=http://127.0.0.1:$PORT HTTPS_PROXY=http://127.0.0.1:$PORT NO_PROXY=127.0.0.1
export GOPROXY=direct GOSUMDB=off GOINSECURE=marquekey.com GOFLAGS=-modcacherw GOMODCACHE="$WORK/modcache" GOWORK=off
go version
go list -m "marquekey.com/go@$VERSION"
go list -m "marquekey.com/go/format@$VERSION"
go get "marquekey.com/go@$VERSION"
go build ./...
echo go-import-ok
