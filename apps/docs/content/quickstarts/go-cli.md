---
title: Go command line quickstart
description: Require a license in a Go command line tool.
---

A command line tool activates once and then verifies offline on every run.

## Install and initialize

```bash
go get marquekey.com/go
marquekey init
```

The `marquekey` command comes from the CLI: see [Install and update](/cli/install-and-update).

The SDK needs Go 1.27 or later: licenses are signed with ML-DSA-65 and Ed25519, and `crypto/mldsa` arrived in Go 1.27. Do not build with `GOFIPS140=v1.0.0`: the FIPS 140-3 module v1.0.0 has no ML-DSA, so `marquekey.Load` fails with `invalid_config` and the cause `runtime_without_mldsa`, and an installed license is left untouched. An instance without network activates, refreshes and deactivates with a request file or its text; there is no QR code.

## Load the license

```go test file=license.go
package main

import (
	"context"

	marquekey "marquekey.com/go"
)

func loadLicense(ctx context.Context) (*marquekey.License, error) {
	return marquekey.Load(ctx, marquekey.Config{
		Product:      "prod_dev",
		PublicKeys:   []string{""},
		DevPublicKey: devPublicKey,
		Server:       "http://127.0.0.1:4242",
	})
}
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty public key and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

`init` writes `AutoRefresh: true`. A command line tool is short lived, so remove that line: the SDK then refreshes when the document is close to expiring the next time the tool runs.

## Require a feature

```go test
package main

import (
	"context"
	"fmt"
	"os"
)

func run(ctx context.Context, key string) error {
	license, err := loadLicense(ctx)
	if err != nil {
		return err
	}
	defer license.Close()
	if key != "" {
		if err := license.Activate(ctx, key); err != nil {
			return err
		}
	}
	if err := license.Require("sso"); err != nil {
		return err
	}
	fmt.Println("sso enabled")
	return nil
}

func main() {
	if err := run(context.Background(), os.Getenv("LICENSE_KEY")); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
```

`Require` returns an error with the code `feature_not_licensed` and the upgrade URL when the plan does not include the feature. Read the key from a flag or an environment variable the first time and call `Activate` only when you have one; after the first activation the license is stored under `.marquekey/`.

```go test hidden file=main_test.go
package main

import (
	"context"
	"os"
	"testing"
)

func TestRun(t *testing.T) {
	if err := run(context.Background(), os.Getenv("LICENSE_KEY")); err != nil {
		t.Fatal(err)
	}
}
```

## Run it against `marquekey dev`

```bash
marquekey dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> go run -tags marquekeydev .
```

Run the tool again without `LICENSE_KEY`: the license is stored under `.marquekey/`, so `Activate` is only called when a key is given.

## Go live

Use the live public key and build without the `marquekeydev` tag. See [Test and live mode](/guides/test-and-live).
