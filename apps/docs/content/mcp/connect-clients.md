---
title: Connect a client
description: Register the Marquekey MCP server in Claude Code, Cursor, VS Code and Claude Desktop.
---

`marquekey mcp install --print` prints the commands or JSON for each client and does not edit any configuration file.

## Claude Code

Add the server with the command the tool prints, which runs `marquekey mcp` over standard input and output.

## Cursor, VS Code and Claude Desktop

Paste the JSON block the tool prints into the MCP configuration of the client.

## Check

Ask the agent to list your products. Without a credential the server answers `credential_missing`; run `marquekey auth login` first.
