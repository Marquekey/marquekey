---
title: Auto-update with a signed manifest
description: Let your product ask for the latest release, check its signed manifest and install a file with the SDK, with a rollback guard.
---

A product that updates itself should not trust a URL, a bucket or a mirror. Every published release has a manifest signed by the same issuer that signs the licenses of the product. The SDK verifies it with the public key your product already embeds, downloads one file through a short lived URL and checks its size and sha256 against the manifest before it keeps it. A tampered file or a hijacked bucket cannot install without the key of your issuer.

The manifest proves integrity and origin offline. It does not authorize anything: the server decides who may download when it builds the URL (see [Gate downloads behind a license](/downloads/gate-downloads)). It is not a replacement for the signature of the platform, such as Authenticode or notarization, which you still do in your CI.

## The flow

1. The instance must be activated. `checkUpdate` and `download` sign their requests with the key of the instance, so an instance with no license gets `invalid_license_key`.
2. `checkUpdate({ slug, channel })` asks `GET /v1/instance/artifacts/latest` for the latest release of that artifact the license may download. It verifies the manifest and returns its claims, or `null` when there is nothing to install.
3. You pick one of `update.files`.
4. `download(path, { to })` asks for a signed URL for that file, streams it into the folder `to` under its path, and verifies size and sha256 on the way. The file is written to a temporary name and renamed when it checks out. On any mismatch it answers `artifact_integrity_failed` and keeps nothing.
5. After a successful install the SDK stores the release in its memory, so that release and any older one are not offered again.

## TypeScript

```ts test
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

const license = await Marquekey.load({
  product: "prod_dev",
  publicKey: "",
  devPublicKey,
  server: "http://127.0.0.1:4242",
});

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}

const update = await license.checkUpdate({ slug: "server", channel: "stable" });
if (update !== null) {
  const file = update.files.find((candidate) => candidate.path === "app-linux-amd64.tar.gz");
  if (file !== undefined) {
    await license.download(file.path, { to: "./incoming" });
  }
}
```

`update` holds the signed claims: `name` (the artifact slug), `channel`, `version`, `pub` (the publication time), `sub` (the release id) and `files`, each with `path`, `size`, `sha256` and `platform`, which every file has (in TypeScript read it as `file.platform`; the Go `UpdateFile` does not expose it, so in Go choose the file by `Path`). The file is installed with mode 0644, so make it executable yourself if you need to.

```ts test hidden
if (update !== null) {
  throw new Error("the dev simulator has no releases");
}
```

## Go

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

```go test file=update.go
package main

import (
	"context"

	marquekey "marquekey.com/go"
)

func installUpdate(ctx context.Context, license *marquekey.License, dir string) (bool, error) {
	update, err := license.CheckUpdate(ctx, "server", "stable")
	if err != nil || update == nil {
		return false, err
	}
	for _, file := range update.Files {
		if file.Path == "app-linux-amd64.tar.gz" {
			return true, license.Download(ctx, file.Path, dir)
		}
	}
	return false, nil
}
```

```go test hidden file=update_test.go
package main

import (
	"context"
	"os"
	"testing"
)

func TestInstallUpdate(t *testing.T) {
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
	installed, err := installUpdate(ctx, license, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if installed {
		t.Fatal("the dev simulator has no releases")
	}
}
```

The Go `Update` has `Release`, `Name`, `Channel`, `Version`, `Published` and `Files` (`Path`, `Size`, `SHA256`).

## What the rollback guard does

- The SDK keeps the highest `pub` it installed for each channel and artifact name, and the release ids it installed. `checkUpdate` answers `null` for a release it already installed and for one published before the installed one, so withdrawing a release or serving an old manifest never moves a product backwards or leaves it in error.
- Re-signing a release, which the server does before its manifest expires, keeps `pub`, so a renewed manifest never looks like an older one.
- The first install pins the channel. Asking for another channel afterwards is a configuration error (`invalid_config`), so a product on `stable` cannot be moved to `beta` by a request.
- `checkUpdate` answers `null` when the server has no release for that artifact and channel. A manifest that does not match what you asked (another artifact name or another channel) is refused with `invalid_document` and the cause `stale_document`, and nothing is saved.

## Errors

| Code | Meaning |
|---|---|
| `artifact_not_licensed` (403) | The license does not meet the access rule of the latest release. The error carries `missing` (the part of the rule that failed) and `upgradeUrl`: `ArtifactNotLicensedError` in TypeScript, `Missing` and `UpgradeURL` of `*marquekey.Error` in Go |
| `invalid_document` | The manifest is not valid, or it is for another artifact or channel (cause `stale_document`) |
| `artifact_integrity_failed` | The downloaded file does not match the signed manifest. Retry, and tell the vendor if it repeats |
| `artifact_manifest_expired` | The signed manifest of this release expired on `{date}`. Retry later; if it repeats, ask the vendor to check the release |
| `invalid_license_key` | The instance is not activated |
| `invalid_config` | `download` before `checkUpdate`, a file that is not in the manifest, a channel other than the pinned one or a bad `to` |

The codes of the server are in [API error codes](/errors/api-errors) and those of the SDK in [SDK error codes](/errors/sdk-errors).

## Test it

The test blocks on this page run in CI against `marquekey dev`, which has no releases, so they take the branch with nothing to install. The install path, with a real manifest, a signed URL, the integrity check and the rollback guard, is covered by `apps/api/src/artifacts/artifacts.sdk.test.ts`, which runs both SDKs against the real routes.

## Next

- [Gate downloads behind a license](/downloads/gate-downloads)
- [Registry recipe with short lived pull tokens](/downloads/registry-recipe)
- [TypeScript SDK reference](/reference/sdk-typescript)
