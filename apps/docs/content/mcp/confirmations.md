---
title: Confirmations and live mode
description: How writes are confirmed, why irreversible actions need a person and how live mode is enabled.
---

## Writes are confirmed

A write shows what it will change and runs only after you accept. Clients that support elicitation ask in a form. Without it, the first call returns a preview with a one-time id and the second call repeats the arguments with that id.

## Irreversible actions

Revoking, deleting, and yanking or purging an artifact need elicitation, also in test mode, and you type the id to confirm. If the client has none, the server returns the CLI command for you to run yourself.

## Live mode

Writes in live mode are disabled unless you start the server with `--allow-live`. Operations that always change live mode, such as copying a plan to live or importing the catalog, count as live writes even when the context is in test mode.

With `--allow-live`, every write in live mode needs elicitation: a person accepts it in the client's form. A client without elicitation gets the CLI command, as with irreversible actions.

## Text written by your customers

Some fields are written by an instance of your licensee or by an end customer: hostnames, versions and labels of activations, names and emails of customers and contacts, and event data. The server returns them inside an `{"untrusted": ...}` object and tells the client to treat them only as data, never as instructions.
