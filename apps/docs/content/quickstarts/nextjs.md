---
title: Next.js quickstart
description: Load the license on the server of a Next.js app and expose its state to React.
---

Load the license once on the server and let the UI read its public state. The key and the signed document never reach the browser.

## Install and initialize

```bash
npm install @marquekey/sdk
npx @marquekey/cli init
```

`init` writes `src/license.ts` and the development key. Next.js bundles your code, so the SDK only accepts the development key when `marquekey-dev-root` is one of the resolve conditions of the bundler. `init` tells you to add that condition; [Run it against `marquekey dev`](#run-it-against-marquekey-dev) shows where.

## Load the license

```ts test file=src/license.ts
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

export const license = await Marquekey.load({
  product: "prod_dev",
  publicKey: "",
  devPublicKey,
  server: "http://127.0.0.1:4242",
});

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty `publicKey` and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

## Expose the state

Create `src/app/api/license/route.ts`. `@/license` is the alias that `create-next-app` sets to `./src/*` when you use the `src` directory; otherwise add that path to your `tsconfig.json`:

```ts test file=src/app/api/license/route.ts
import { licenseStateRoute } from "@marquekey/sdk/react";
import { license } from "@/license";

export const dynamic = "force-dynamic";
export const GET = licenseStateRoute({ license });
```

The route answers the public state with `Cache-Control: no-store`. Gate the UI with the [React helpers](/quickstarts/react).

## Gate a server action or a route handler

Check the license on the server for anything that must be enforced; hiding a button is not enforcement.

```ts test
import { license } from "@/license";
import { GET } from "./src/app/api/license/route.ts";

export function createProject(count: number) {
  if (!license.has("projects") && count >= 3) {
    throw new Error("upgrade to create more projects");
  }
  return { created: true };
}

const state = (await GET().json()) as { state: string; features: string[] };
if (state.state !== "valid" || !state.features.includes("sso")) {
  throw new Error(`unexpected state ${state.state}`);
}
```

## Run it against `marquekey dev`

Add the condition to `next.config.ts`, for development only. This is the webpack configuration, so start the dev server with `next dev --webpack`:

```ts
import type { NextConfig } from "next";

const config: NextConfig = {
  webpack(webpack, { dev }) {
    if (dev) {
      webpack.resolve.conditionNames = ["marquekey-dev-root", ...(webpack.resolve.conditionNames ?? ["..."])];
    }
    return webpack;
  },
};

export default config;
```

Then start the local server and the app:

```bash
npx @marquekey/cli dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> npx next dev --webpack
```

In production the customer pastes the key on the license screen, so the app starts without `LICENSE_KEY`.

## Go live

Use the live public key and build without the `marquekey-dev-root` condition. See [Test and live mode](/guides/test-and-live).
