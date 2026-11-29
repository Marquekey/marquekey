#!/usr/bin/env bash
set -euo pipefail
export GOPROXY=off GOTOOLCHAIN=local GOWORK=off GOFLAGS=-mod=mod
SOURCE=${1:?source checkout}
WORK=${2:?scratch directory}
rm -rf "$WORK"
mkdir -p "$WORK"
cd "$WORK"
cat >go.mod <<MOD
module example.invalid/consumer

go 1.25

require (
	marquekey.com/go v1.0.0
	marquekey.com/go/format v1.0.0
)

replace marquekey.com/go => $SOURCE/packages/sdk-go

replace marquekey.com/go/format => $SOURCE/packages/sdk-go/format
MOD
cat >main.go <<'GO'
package main

import (
	"context"
	"fmt"

	marquekey "marquekey.com/go"
	"marquekey.com/go/format"
)

func main() {
	_, err := marquekey.VerifyBrand(context.Background(), marquekey.Config{}, "", nil)
	fmt.Println(marquekey.MemoryStorage() != nil, marquekey.State(""), err != nil, format.ErrUnsupportedVersion)
}
GO
go build ./...
echo go-replace-ok
