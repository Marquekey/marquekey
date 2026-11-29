---
title: TypeScript quickstart
description: Install the TypeScript SDK, load a license, check a feature and run it against a local server.
---

This is the shortest path with the TypeScript SDK. Pick the quickstart for your kind of app when you are done: [Hono](/quickstarts/hono), [Express](/quickstarts/express), [Next.js](/quickstarts/nextjs), [Electron](/quickstarts/electron) or a [command line tool](/quickstarts/typescript-cli). For the UI, see [React](/quickstarts/react).

## Install

```bash
npm install @marquekey/sdk
```

The SDK runs on Node 24.7 or later, Bun 1.4.5 or later, Deno 2.9.9 or later and browsers. It verifies licenses offline and talks to the server only to activate and refresh.

Licenses are signed with ML-DSA-65 and Ed25519, so the runtime needs ML-DSA-65 in WebCrypto. Node 22 does not have it: there the SDK fails at load with `invalid_config` and the cause `runtime_without_mldsa`, and an installed license is left untouched. If your app runs on the runtime of your customer, declare `"engines": { "node": ">=24.7" }` in your package or ship the runtime with it. In a browser bundle the SDK uses the WebCrypto ML-DSA-65 of the browser, or a JavaScript implementation when the browser does not have one.

## Initialize

From the folder of your project:

```bash
npx @marquekey/cli init
```

`init` detects your language and framework, shows the changes as a diff and applies them when you accept. It adds `src/license.ts`, wires a development key and, for Hono and Express, a first gate. Run `init --dry-run` to see the diff without writing anything.

## The three lines

```ts test
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

const license = await Marquekey.load({
  product: "prod_dev",
  publicKey: "",
  devPublicKey,
  server: "http://127.0.0.1:4242",
});

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}
if (license.has("sso")) {
  console.log("sso is licensed");
}
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty `publicKey` and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

`publicKey` is the public key of your product for the mode you are building in. `devPublicKey` is the root of the development server and is only accepted when the app runs with the `marquekey-dev-root` condition, so a release build never trusts it.

```ts test hidden
if (license.state !== "valid" || !license.has("sso") || license.limit("seats") !== 10) {
  throw new Error(`unexpected license: ${license.state}`);
}
```

## Run it against `marquekey dev`

```bash
npx @marquekey/cli dev --features sso,audit --limit seats=10
```

`marquekey dev` starts a license server on your machine, with its own development root, and prints a license key. Run your app with `bun --conditions=marquekey-dev-root` or `node --conditions=marquekey-dev-root` and set that key as `LICENSE_KEY`. In production nobody sets it: the customer pastes the key on the license screen and the SDK stores the license. Its root and its issuer are hybrid post-quantum keys, so `marquekey dev` needs a runtime with ML-DSA-65 (Go 1.27 or later for the CLI) and checks it before it opens the root: without it, the command fails with a message that says so and the saved root is left as it is. The development public key is 2657 characters. Nothing here needs an account, a database or a network.

## Where the license is stored

The SDK keeps its state in `.marquekey/<product>/license.json` under the working directory. Treat that file like the license key itself: do not commit it, do not copy it between machines.

## Show the license screen

Customers paste their key, see the plan and deactivate an instance from a ready page. See the [Hono quickstart](/quickstarts/hono#the-license-screen) for how to mount it behind your own admin check.

## Go live

1. Make the product live in the dashboard (see [Test and live mode](/guides/test-and-live)).
2. Replace the test public key with the live one. A key from the other mode fails with `mode_mismatch`.
3. Build without the `marquekey-dev-root` condition. The development key is never part of a release.

## Next

- [Offline and air-gapped](/guides/offline-and-air-gapped)
- [SDK error codes](/errors/sdk-errors)
