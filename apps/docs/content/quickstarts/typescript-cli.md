---
title: TypeScript command line quickstart
description: Require a license in a Node or Bun command line tool.
---

A command line tool activates once, then verifies offline on every run.

## Install and initialize

```bash
npm install @marquekey/sdk
npx @marquekey/cli init
```

## Require a feature

```ts test
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

const license = await Marquekey.load({
  product: "prod_dev",
  publicKey: "",
  devPublicKey,
  server: "http://127.0.0.1:4242",
  autoRefresh: false,
});

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}
if (!license.has("sso")) {
  console.error("This command needs a license with sso");
  process.exit(1);
}
console.log("sso enabled");
```

A command line tool is short lived, so turn `autoRefresh` off: the SDK refreshes when the document is close to expiring the next time the tool runs.

```ts test hidden
if (license.state !== "valid") {
  throw new Error(`unexpected state ${license.state}`);
}
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty `publicKey` and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

## Run it against `marquekey dev`

```bash
npx @marquekey/cli dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> bun --conditions=marquekey-dev-root src/index.ts
```

## Let the user activate

Read the key from an environment variable or ask for it once, and call `activate` only when you have one, as the example does. After the first activation the license is stored in `.marquekey/`, so later runs only need `load`.

## Go live

Use the live public key and build without the `marquekey-dev-root` condition. See [Test and live mode](/guides/test-and-live).
