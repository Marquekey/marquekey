---
title: Go quickstart
description: Verify Marquekey licenses in a Go server and gate HTTP handlers behind features.
---

The Go SDK verifies the same signed documents as the TypeScript SDK, with the same behavior for activation, refresh, grace and limits. For a command line tool, see the [Go command line quickstart](/quickstarts/go-cli).

## Install and initialize

```bash
go get marquekey.com/go
marquekey init
```

The `marquekey` command comes from the CLI: see [Install and update](/cli/install-and-update).

The SDK needs Go 1.27 or later: licenses are signed with ML-DSA-65 and Ed25519 together, and Go verifies ML-DSA-65 with `crypto/mldsa` from 1.27. The FIPS 140-3 module of Go, selected with `GOFIPS140=v1.0.0`, does not include ML-DSA: a program built or run with it fails at load with `invalid_config` and the cause `runtime_without_mldsa`, and an installed license is left untouched. Build without that setting. An instance without network activates, refreshes and deactivates with a request file or its text; there is no QR code. See [Post-quantum cryptography](/security/post-quantum).

`init` detects your module, writes `license.go` with the three lines, a `license_dev.go` that exists only with the build tag `marquekeydev`, and a `license_nodev.go` for every other build. The development key is never part of a release build.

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
		AutoRefresh:  true,
	})
}
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty public key and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

`AutoRefresh` is read literally in Go: set it to `true` for a long running server so the license refreshes in the background.

## Gate handlers

```go test
package main

import (
	"context"
	"log"
	"net/http"
	"os"

	marquekey "marquekey.com/go"
	"marquekey.com/go/marquekeyhttp"
)

func routes(license *marquekey.License) http.Handler {
	mux := http.NewServeMux()
	sso := marquekeyhttp.RequireFeature(license, "sso")
	mux.Handle("/sso/settings", sso(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("SSO settings"))
	})))
	return mux
}

func main() {
	ctx := context.Background()
	license, err := loadLicense(ctx)
	if err != nil {
		log.Fatal(err)
	}
	defer license.Close()
	if key := os.Getenv("LICENSE_KEY"); key != "" {
		if err := license.Activate(ctx, key); err != nil {
			log.Fatal(err)
		}
	}
	log.Fatal(http.ListenAndServe(":8080", routes(license)))
}
```

- A handler behind a feature the plan does not include answers `402` with `code: "feature_not_licensed"`, the feature and the upgrade URL.
- During `grace` the request passes and the response carries the `Marquekey-License-State: grace` header.
- `license.Limit("seats")` returns the licensed limit and whether the plan defines one; compare it with your own count before creating one more.

```go test hidden file=main_test.go
package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"marquekey.com/go"
)

func TestGate(t *testing.T) {
	ctx := context.Background()
	license, err := loadLicense(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer license.Close()
	if key := os.Getenv("LICENSE_KEY"); key != "" {
		if err := license.Activate(ctx, key); err != nil {
			t.Fatal(err)
		}
	}
	if license.State() != marquekey.StateValid {
		t.Fatalf("state %s", license.State())
	}
	if limit, ok := license.Limit("seats"); !ok || limit != 10 {
		t.Fatalf("seats %d %v", limit, ok)
	}
	server := httptest.NewServer(routes(license))
	defer server.Close()
	response, err := http.Get(server.URL + "/sso/settings")
	if err != nil || response.StatusCode != http.StatusOK {
		t.Fatalf("sso answered %v %v", response, err)
	}
}
```

## Run it against `marquekey dev`

```bash
marquekey dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> go run -tags marquekeydev .
```

## Go live

Use the live public key and build without the `marquekeydev` tag. See [Test and live mode](/guides/test-and-live).

## More

- [The license format](/format/overview), if you want to verify without the SDK.
- [SDK error codes](/errors/sdk-errors)
