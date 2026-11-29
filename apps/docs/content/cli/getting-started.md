---
title: CLI getting started
description: Sign in with the marquekey CLI, pick a product and mode and run your first command.
---

The `marquekey` command line tool covers everything the API does, plus helpers for development.

## Sign in

```bash
marquekey auth login
```

Login tests the connection and saves a profile. Check which profile is active with `marquekey auth status` and switch with `marquekey auth use <profile>`.

## Product and mode

Commands take `--product` and `--mode` (`test` or `live`). In a repository, `marquekey init` saves the product and the test mode in `.marquekey/context.json`, so the commands you run in that folder use them without the flags. The flags still win over the file.

```json
{
  "version": 1,
  "product": "prod_01J...",
  "mode": "test"
}
```

Commit the file: it holds no secret, and `init` adds it to `.gitignore` as an exception to the rest of `.marquekey/`. When you run `init` without signing in, it wires the local development server and does not write the file.

## Run a command

Every operation of the API is a command under `api`:

```bash
marquekey api licenses list --mode test
```

Output is JSON when it is not a terminal. See [API commands](/cli/api-commands) and the [command reference](/cli/reference).

## Completion

`marquekey completion install` adds shell completion to your startup file.
