---
title: MCP getting started
description: Let an AI agent inspect licenses and explain activation failures through the Marquekey MCP server.
---

`marquekey mcp` runs a Model Context Protocol server over standard input and output. It uses the credential and the context of the CLI.

## What agents can do

- Search and read products, customers, licenses, activations and events.
- Explain why an activation failed with `explain_activation_failure`.
- Make small changes such as suspending a license, after a confirmation.
- Create payment links, follow orders and subscriptions, extend trials, read reports, publish artifacts and explain a payment or a webhook delivery. See [Sales, payments and explanations](/mcp/sales-and-payments).

## What agents cannot do

Going live, managing roots and issuers, creating API keys, inviting members, changing or removing a member and deleting test data are dashboard-only and are never available to the MCP server.

Custom roles and their grants by product can be changed with `call_operation`. They change the whole account, so they count as live writes: they need `--allow-live` and a person who accepts them in the client's form. Revoking an API key or an invitation cannot be undone, so it needs a client with elicitation. See [Confirmations](/mcp/confirmations).

## Register it

`marquekey mcp install --print` prints the registration for each client. See [Connect a client](/mcp/connect-clients).
