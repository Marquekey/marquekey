---
title: API commands
description: How the generated api commands map to API operations, take parameters and bodies and page results.
---

Each operation of the API has a command named `api <resource> <operation>`. The list is generated from the OpenAPI document, so a new operation has its command in the next release without any code.

## Parameters

Path parameters are positional arguments. Query parameters and body fields are flags.

## Bodies

Pass a whole body with `--body`: inline JSON, `@file.json` to read a file, or `-` for standard input.

```bash
marquekey api licenses create --body @license.json
```

## Output

In a terminal, the command prints the response of the API as indented JSON. A failure prints its code, message and next step, and exits with a code described in the [CLI error codes](/errors/cli-errors).

With `--json`, or when standard output is not a terminal, the command prints the JSON document of [Scripting and CI](/cli/scripting-and-ci): the response is in `result` (a list is in `.result.data`) and a failure is in `error`.

## Find a command

`marquekey commands --json` prints every command with its flags. The [command reference](/cli/reference) is generated from it.
