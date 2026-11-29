---
title: CLI privacy
description: What the marquekey CLI sends, to whom, and what it stores on your computer.
---

## What the CLI sends

The CLI talks only to the server of the profile you use. It has no telemetry and no analytics: it does not report which commands you run or send data to anyone else.

`marquekey update` downloads the release manifest and the binary from the origin that your server names, and verifies the signature before installing anything.

## What it stores

- **Profiles:** the server address and the settings of each profile, in `config.json` inside the `marquekey` folder of your configuration directory.
- **Tokens:** in the keychain of your operating system. When the keychain is not available, they go in a `credentials.json` file in the same folder that only your user can read. The CLI refuses to use a file that other users of the computer can read.
- **Context:** `.marquekey/context.json` in a repository, with the product and mode of that folder, and a profile if you add one by hand. `marquekey init` writes it. It holds no secret.
- **Cache:** temporary data in the cache folder.

The files and folders are listed in [Environment variables](/cli/environment-variables).

## Secrets in output

Secrets such as license keys are shown once, when they are created. In CI prefer an API key in `MARQUEKEY_TOKEN` and keep it out of logs.

## Sign out

```bash
marquekey auth logout
```

closes the CLI session on the server and removes the profile and its token from the keychain or from `credentials.json`. A profile that uses an API key only leaves this computer: the key stays valid until it expires or you revoke it in the dashboard, and the CLI warns you about it. `marquekey auth logout --all` signs out of every profile.
