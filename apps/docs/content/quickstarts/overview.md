---
title: Quickstarts
description: Pick the quickstart for your language and type of app to verify your first license.
---

Every quickstart follows the same path: install the SDK, add the lines that load and verify a license, run `marquekey dev` for a local server and switch to live. The TypeScript server quickstarts and the React one also show the license screen.

## Pick yours

- [TypeScript](/quickstarts/typescript): the shortest path, then [Hono](/quickstarts/hono), [Express](/quickstarts/express), [Next.js](/quickstarts/nextjs), [Electron](/quickstarts/electron) and [command line tools](/quickstarts/typescript-cli).
- [React](/quickstarts/react): gate parts of the UI behind a feature and show the license screen.
- [Go](/quickstarts/go): servers, and [command line tools](/quickstarts/go-cli).

Every code block marked as a test in these pages is run against `marquekey dev` in CI exactly as written, so what you read here works. The blocks use what `init` writes in development: the product `prod_dev`, an empty `publicKey` and the server `http://127.0.0.1:4242`, which is where `marquekey dev` listens.

## What you need

- A Marquekey server, either [self-hosted](/guides/self-hosted) or the cloud.
- A product with at least one plan in its catalog.
- The public key of the product, which the dashboard shows for each mode.

## How it works

Your app holds the public key and verifies the signed license on the customer machine, with no network call. It only reaches the server to activate and to refresh. Read [Offline and air-gapped](/guides/offline-and-air-gapped) to see what keeps working without a connection.
