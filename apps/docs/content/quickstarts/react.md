---
title: React quickstart
description: Gate parts of a React UI behind licensed features and show the license screen.
---

The React helpers read the public state of the license from your server and re-render when it changes. Enforce on the server; use the UI gate to hide what the customer cannot use.

## Install

```bash
npm install @marquekey/sdk
```

`react` 18 or later is a peer dependency.

## Expose the state from your server

The helpers read a JSON endpoint of yours. With Hono it is one line (see the [Hono quickstart](/quickstarts/hono)); with Next.js use `licenseStateRoute` (see the [Next.js quickstart](/quickstarts/nextjs)).

```ts test file=server.ts
import { Marquekey } from "@marquekey/sdk";
import { licenseState } from "@marquekey/sdk/hono";
import { devPublicKey } from "#marquekey-dev";
import { Hono } from "hono";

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

export const app = new Hono();
app.get("/api/license", licenseState({ license }));
```

These are the values `init` writes in development, before you sign in with `marquekey auth login`: the product `prod_dev`, an empty `publicKey` and the server of `marquekey dev`. Once you sign in, `init` writes the id of your product, its public key and your server instead.

## Gate the UI

```tsx test
import { Gate, LicenseProvider, UpgradeButton, useLicense } from "@marquekey/sdk/react";
import { renderToStaticMarkup } from "react-dom/server";
import { app } from "./server.ts";

function Seats() {
  const license = useLicense();
  return <p>Seats: {license.limit("seats")}</p>;
}

function Settings() {
  return (
    <>
      <Gate feature="sso">
        <p>SSO settings</p>
      </Gate>
      <Gate feature="reports" fallback={<UpgradeButton feature="reports" />} />
      <Seats />
    </>
  );
}

export function App() {
  return (
    <LicenseProvider source="/api/license">
      <Settings />
    </LicenseProvider>
  );
}
```

- `<Gate feature>` renders its children when the feature is licensed or the license is in `grace`, nothing while the first state loads, and a neutral notice with an upgrade button otherwise. Pass `fallback` to replace the notice.
- `useLicense()` gives `has(feature)`, `limit(key)` (infinite when the plan has no limit, `0` without a usable license), `upgradeUrl(feature)` and `refresh()`.
- The provider refreshes when the tab regains focus. Pass `events` with a server-sent events URL to refresh on change.
- Colors and radius come from CSS variables (`--mk-surface`, `--mk-text`, `--mk-border`, `--mk-radius`, and `--mk-accent` and `--mk-accent-text` for the upgrade button), so the notice follows your theme.

```tsx test hidden
const initial = await (await app.request("/api/license")).json();
const html = renderToStaticMarkup(
  <LicenseProvider source="/api/license" initial={initial}>
    <Settings />
  </LicenseProvider>,
);
if (!html.includes("SSO settings") || !html.includes("Seats: 10") || html.includes("reports is not included")) {
  throw new Error(html);
}
```

## Run it against `marquekey dev`

The state comes from your server, so run the server of the [Hono quickstart](/quickstarts/hono#run-it-against-marquekey-dev) against `marquekey dev` and point `LicenseProvider` at its `/api/license`.

## The license screen

`<LicenseScreen>` from `@marquekey/sdk/ui` is the interactive version of the license page and `licenseScreenHandler` is the server-rendered one without JavaScript. Both need an `authorize` callback: see the [Hono quickstart](/quickstarts/hono#the-license-screen).

## Go live

Gate the UI with the live license of your server; nothing in React changes. See [Test and live mode](/guides/test-and-live).
