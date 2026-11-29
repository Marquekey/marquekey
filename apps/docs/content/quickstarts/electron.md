---
title: Electron quickstart
description: Verify licenses in an Electron app, keep the license in the user data folder and expose features to the renderer.
---

Load the license in the main process. The license file lives in the user data folder of the app, so it survives updates.

## Install and initialize

```bash
npm install @marquekey/sdk
npx @marquekey/cli init
```

## Load the license

```ts test file=license.ts
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

export async function loadLicense(userData: string) {
  return Marquekey.load({
    product: "prod_dev",
    publicKey: "",
    devPublicKey,
    server: "http://127.0.0.1:4242",
    storage: Marquekey.fileStorage(userData),
  });
}
```

The block above has the shape of what `init` writes, with these values in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty `publicKey` and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

Call it from the main process with the user data folder of the app:

```ts
import { app, ipcMain } from "electron";
import { loadLicense } from "./license";

const license = await loadLicense(app.getPath("userData"));
ipcMain.handle("license:has", (_event, feature: string) => license.has(feature));
```

The renderer asks the main process whether a feature is licensed. Never verify in the renderer: it runs web content.

## Activate and react to changes

```ts test
import { join } from "node:path";
import { loadLicense } from "./license.ts";

const license = await loadLicense(join(process.cwd(), "user-data"));
const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}
console.log(`sso: ${license.has("sso")}`);
```

```ts test hidden
if (license.state !== "valid" || !license.has("sso")) {
  throw new Error(`unexpected state ${license.state}`);
}
```

Activation needs the network once. After that the app verifies offline, refreshes in the background and moves to `grace` instead of stopping if your server is unreachable.

## Run it against `marquekey dev`

The main process only accepts the development key when it runs with the `marquekey-dev-root` condition. If you bundle the main process, add the condition to the resolve conditions of that bundler. If you run it unbundled, pass it to Electron through `NODE_OPTIONS`:

```bash
npx @marquekey/cli dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> NODE_OPTIONS=--conditions=marquekey-dev-root npx electron .
```

`init` only adds the condition to scripts that start with `bun`, `node`, `tsx`, `ts-node` or `nodemon`, and with a bundler it only prints a note. With a script such as `electron .` it tells you to do it by hand.

In production the customer pastes the key on the license screen, so the app starts without `LICENSE_KEY`.

## Go live

Use the live public key and package the app without the `marquekey-dev-root` condition. See [Test and live mode](/guides/test-and-live).
