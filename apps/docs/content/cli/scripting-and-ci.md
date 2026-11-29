---
title: Scripting and CI
description: Use the CLI in scripts and CI with JSON output, exit codes and live writes without a terminal.
---

## JSON output

Output is JSON when standard output is not a terminal. Force it with `--json`, or force text with `--json=false`.

Every command prints one JSON document with the same keys:

- `ok`: `true` when the command worked.
- `result`: what the command returns when it worked. For an `api` command it is the response of the API, so a list is in `.result.data`.
- `error`: the code, message and next steps when it failed.
- `exitCode`: the exit code when it failed.
- `warnings`: a list, empty when there is nothing to say.

```bash
marquekey api licenses list --mode test --json | jq '.result.data'
```

## Exit codes

Every failure has a stable code and an exit code, so scripts can branch without parsing text. See the [CLI error codes](/errors/cli-errors).

## Live mode in scripts

A command that writes to live mode asks you to type the product slug first. Without a terminal, or with `--json`, it cannot ask: it fails with `confirmation_required` and exit code 2, and nothing changes. Pass `--yes` in a pipeline that has to write to live mode:

```bash
marquekey api licenses create --mode live --body @license.json --yes
```

## Profiles in CI

In CI, set `MARQUEKEY_URL` and `MARQUEKEY_TOKEN` with an API key of the mode your pipeline needs, instead of a saved profile. You can also create the profile with `marquekey auth login` on a machine you trust. Prefer a test key for tests and keep live keys out of pull request pipelines.
