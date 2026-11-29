---
title: Install and update the CLI
description: Install the marquekey CLI with npm, Homebrew or a release binary and keep it current with marquekey update.
---

## Install

Pick one. All of them give you the same `marquekey` command.

```bash
npm install --global @marquekey/cli
```

```bash
brew install marquekey/tap/marquekey
```

Or download the binary for your platform from the `cli/v<version>` release on GitHub. The supported platforms are Linux on x64 and arm64, and macOS on Apple silicon (arm64). There are no builds for Windows or for Intel Macs. Put the file in a folder on your `PATH`.

You can also run it without installing: `npx @marquekey/cli`.

Check the install with `marquekey --version`, then continue with [CLI getting started](/cli/getting-started).

## Update

```bash
marquekey update
```

`marquekey update` asks the server of your active profile which CLI it supports and installs the newest one. It downloads a signed release manifest, verifies the signature against the identity built into the CLI, and refuses a manifest signed by anything else. The binary is replaced only after the file matches the checksum in the manifest.

Add `--check` to only see which version the server supports:

```bash
marquekey update --check
```

If the server runs an older version than the newest CLI, `update` installs the older one that the server supports.

## Installed with npm or Homebrew

When the CLI was installed by a package manager, `marquekey update` does not replace the binary. It prints the command to run instead:

- npm: `npm install --global @marquekey/cli@latest`
- Homebrew: `brew upgrade marquekey/tap/marquekey`

## Errors

If the server has no CLI to offer, the command says why: updates are disabled on that server, the server has not read its release manifest yet, or no published CLI supports its version. See the [CLI error codes](/errors/cli-errors).
