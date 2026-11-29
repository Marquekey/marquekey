---
title: Hono quickstart
description: Gate Hono routes behind licensed features and limits and mount the license screen.
---

## Install and initialize

```bash
npm install @marquekey/sdk hono
npx @marquekey/cli init
```

`init` writes `src/license.ts`, wires the development key and adds a first `requireFeature` to your app. The file below has the shape of what it produces.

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
import { licenseScreenHandler } from "@marquekey/sdk/ui/handler";
import { licenseState, requireFeature, requireLimit } from "@marquekey/sdk/hono";
import { Hono } from "hono";
import { license } from "./license.ts";

const key = process.env.LICENSE_KEY;
if (key) {
  await license.activate(key);
}

const app = new Hono();
let seatsInUse = 3;

app.use("/sso/*", requireFeature("sso", { license }));
app.get("/sso/settings", (c) => c.text("SSO settings"));

app.post("/seats", requireLimit("seats", () => seatsInUse, { license }), (c) => {
  seatsInUse += 1;
  return c.text("seat added");
});

app.get("/api/license", licenseState({ license }));
```

- A route behind a feature the plan does not include answers `402` with `code: "feature_not_licensed"`, the feature and the upgrade URL. Pass `status: 403` if you prefer.
- `requireLimit` blocks creating one more of something when the count is at the licensed limit. It answers `402` with `code: "limit_reached"`. Existing items are never touched.
- While the license is in `grace`, requests still pass and the response carries the `Marquekey-License-State: grace` header.
- `licenseState` returns the public state of the license (features, limits, expiry, upgrade URLs) for your front end. It never includes the key or the document.

## The license screen

```ts test
app.all("/license", (c) =>
  licenseScreenHandler(license, {
    authorize: (request) => request.headers.get("x-admin") === "yes",
    brand: { name: "Acme" },
  })(c.req.raw),
);
```

The screen shows the state, plan, dates, features and limits, lets the customer paste a key, deactivate, confirm a takeover after a restore and make an offline request. `authorize` is required: replace the header check with your own admin check. Without it the SDK fails with `ui_authorize_required`.

```ts test hidden
const allowed = await app.request("/sso/settings");
const page = await app.request("/license", { headers: { "x-admin": "yes" } });
const refused = await app.request("/license");
const state = (await (await app.request("/api/license")).json()) as { state: string; features: string[] };
const first = await app.request("/seats", { method: "POST" });
seatsInUse = 10;
const second = await app.request("/seats", { method: "POST" });
const body = (await second.json()) as { code: string };
if (
  allowed.status !== 200 ||
  page.status !== 200 ||
  refused.status === 200 ||
  state.state !== "valid" ||
  !state.features.includes("sso") ||
  first.status !== 200 ||
  second.status !== 402 ||
  body.code !== "limit_reached"
) {
  throw new Error(`unexpected answers ${allowed.status} ${page.status} ${refused.status} ${first.status} ${second.status}`);
}
```

## Run it against `marquekey dev`

```bash
npx @marquekey/cli dev --features sso --limit seats=10
LICENSE_KEY=<the key it prints> bun --conditions=marquekey-dev-root src/index.ts
```

In production the customer pastes the key on the license screen, so the app starts without `LICENSE_KEY`.

## Go live

Switch to the live public key and build without the `marquekey-dev-root` condition. See [Test and live mode](/guides/test-and-live).
