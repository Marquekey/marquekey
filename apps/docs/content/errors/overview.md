---
title: Errors overview
description: Every error has a stable code, a message and a next step, in the API, the SDKs and the CLI.
---

Errors are part of the product. Each one has a stable `code` you can branch on, a human `message` and a `nextStep` that says what to do.

## Where codes appear

- The API answers problem documents with `code`, `message`, `docUrl` and `nextStep`. See the [API error codes](/errors/api-errors).
- The SDKs report their own codes to your app, and mark which ones are safe to show to your customers. See the [SDK error codes](/errors/sdk-errors).
- The CLI maps each failure to a code and an exit code. See the [CLI error codes](/errors/cli-errors).

## Rules

- Branch on `code`. Messages can change; codes do not.
- The `docUrl` of an error points to its documentation.
- Every code has its own page, `https://docs.marquekey.com/errors/<code>`, that says where the code appears and what to do. Codes with a dot, such as `server_status.suspended`, use an underscore in the page address.
