---
title: Express quickstart
description: Gate Express routes behind licensed features and limits.
---

## Install and initialize

```bash
npm install @marquekey/sdk express
npx @marquekey/cli init
```

## Load the license

```ts test file=license.ts
import { Marquekey } from "@marquekey/sdk";
import { devPublicKey } from "#marquekey-dev";

export const license = await Marquekey.load({
  product: "prod_dev",
  publicKey: "",
  devPublicKey,
  server: "http://127.0.0.1:4242",
});
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty `publicKey` and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

## Gate routes

```ts test
import { licenseState, requireFeature, requireLimit } from "@marquekey/sdk/express";
import express from "express";
import { license } from "./license.ts";

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}

const app = express();
let seatsInUse = 3;

app.use("/sso", requireFeature("sso", { license }));
app.get("/sso/settings", (_req, res) => {
  res.send("SSO settings");
});

app.post("/seats", requireLimit("seats", () => seatsInUse, { license }), (_req, res) => {
  seatsInUse += 1;
  res.send("seat added");
});

app.get("/api/license", licenseState({ license }));
```

The guards behave as in the [Hono quickstart](/quickstarts/hono): `402` with `feature_not_licensed` or `limit_reached`, the `Marquekey-License-State: grace` header during grace, and `licenseState` for your front end.

```ts test hidden
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const allowed = await fetch(`${base}/sso/settings`);
const state = (await (await fetch(`${base}/api/license`)).json()) as { state: string };
seatsInUse = 10;
const full = await fetch(`${base}/seats`, { method: "POST" });
const body = (await full.json()) as { code: string };
server.close();
if (allowed.status !== 200 || state.state !== "valid" || full.status !== 402 || body.code !== "limit_reached") {
  throw new Error(`unexpected answers ${allowed.status} ${state.state} ${full.status}`);
}
```

## Run it against `marquekey dev`

```bash
npx @marquekey/cli dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> node --conditions=marquekey-dev-root dist/index.js
```

In production the customer pastes the key on the license screen, so the app starts without `LICENSE_KEY`.

## The license screen and going live

The license screen is a handler that takes a standard `Request`; mount it as shown in the [Hono quickstart](/quickstarts/hono#the-license-screen). To go live, switch to the live public key and build without the `marquekey-dev-root` condition.
