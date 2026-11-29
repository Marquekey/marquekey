# @marquekey/sdk

The Marquekey SDK for TypeScript (Node 24.7 or later, Bun 1.4.5 or later, Deno 2.9.9 or later and browsers). It verifies signed licenses offline with `@marquekey/format/verify` and talks to the license server only to activate and refresh.

## Runtimes

Licenses carry a hybrid signature, `mldsa65-ed25519`: ML-DSA-65 and Ed25519, and both halves must verify. The SDK needs ML-DSA-65 in WebCrypto:

- Node 24.7 or later (`engines.node` is `>=24.7`). Node 22 and Node 24.6 do not have it. Node prints an `ExperimentalWarning` the first time it uses ML-DSA-65; the result does not change. A Node linked to a system OpenSSL older than 3.5 (some distribution packages) does not have it either.
- Bun 1.4.5 or later and Deno 2.9.9 or later.
- Browsers: bundlers that resolve the `browser` condition (Vite, esbuild, webpack 5 and `bun build --target=browser`) use the WebCrypto ML-DSA-65 of the browser when it has one, and `@noble/post-quantum` for the ML-DSA-65 half when it does not. Node, Bun and Deno never load noble.

In a runtime without ML-DSA-65, `Marquekey.load` and every other call that takes the options fail with `invalid_config`, `cause: "runtime_without_mldsa"` and the next step "Use Node 24.7 or newer, Bun, Deno, Go 1.27 without GOFIPS140=v1.0.0, or Python with a cryptography release that has ML-DSA". The SDK does not read the storage, so a license already installed stays where it is and works again on a runtime that has ML-DSA-65.

If your product runs on the runtime of your customer (a CLI installed with npm, for example), fix the runtime: declare `engines` with Node `>=24.7` in your package or ship the runtime with the product. Otherwise a customer with a valid license on Node 22 sees `invalid_config`.

There is no QR activation: a signed request measures about 8 KB, more than a QR code holds. Offline activation goes through `offlineRequest` and `installBundle`, as a file or as pasted text.

## Storage

- Without `storage`, the SDK keeps its state in `.marquekey/<product>/license.json` under the working directory (in memory in a browser).
- The directory of `Marquekey.fileStorage(dir)` and the default directory are resolved to an absolute path once, when the storage is created: a later `chdir` never moves the file nor creates a second instance identity. To stop depending on the working directory, pass an absolute data directory of the app, for example `Marquekey.fileStorage("/var/lib/acme")`.
- The file is written with mode `0600` inside a `0700` directory, atomically (temporary file and `rename`).

## `license.json` is a secret

`license.json` holds the private key of the instance (an 86-character seed; the public key and the instance id are derived from it on every load), its `epoch`, the signed document and the `lkh` of the license key. The `lkh` is a bearer secret: whoever has it can activate the license on another machine. So:

- treat `license.json` like the license key itself: never commit it (`marquekey init` adds `.marquekey/` to `.gitignore`), never ship it in a container image, a shared backup or a support bundle;
- never copy it between machines: a copy shares the identity of the instance;
- a custom adapter (`{ read, write, compareAndSet?, subscribe? }`) that keeps the state in a database must protect it the same way (encryption at rest and restricted access).

The file is not authenticated. The SDK verifies the document again on every load, rejects a document older than the last one accepted for the same license (`invalid_document` with the cause `stale_document`) and keeps the highest clock it has seen to detect a clock moved back (`clock_rollback`).

## License screen: `instance` and `details`

Both are read only and never call the network.

- `license.instance` is `{ id, epoch, activationId }`: `id` is the instance id (the `jkt`, the thumbprint of its key), the one a vendor uses to create a trial for this instance; `epoch` grows with each restore; `activationId` is the id the server gave to the last network activation, or `null` (no activation, a bundle installed from a file, or after `deactivate`).
- `license.details` is `null` while the license is `unlicensed`. Otherwise it reads the accepted document and its issuer certificate: `{ licenseId, plan, features, limits, issuedAt, expiresAt, graceUntil, contractEndsAt, term, customer, mode }`. Dates are ISO strings; `graceUntil` already takes the issuer certificate into account; `contractEndsAt` is `null` without a contract end; `customer` is `{ id, name }` only when the document carries the customer name, else `null`. It stays readable when the license is `expired`, so the app can say since when.

## Trials

Marquekey says whether the product offers a trial; the product decides whether and how to show it.

- `Marquekey.trialAvailable(options)` answers `{ available, days }`: `available` when the store and the trials of the product are on in the mode of `publicKey`. It never throws: without `server`, without network or with a server error it answers `{ available: false, days: null }`.
- `Marquekey.trialUrl(options, { returnUrl, email? })` signs a `trial-request+jwt` with the key of the instance, sends it to the server (`POST /v1/instance/trial/requests` with `{ request, mode }`), keeps its nonce in the storage and returns the short trial page of the store with an id in the fragment (`.../trial#id=trq_...`), or `null` when the trial is not offered. The server keeps the request for `trials.requestMaxAgeMinutes` and the store uses it up when the trial starts; without network it fails with `network_error`, as the trial needs the store open in a browser anyway. `returnUrl` is `https` (or `http` on `localhost` in test mode); open the URL in the browser of the person; the store never redirects back on its own.
- `Marquekey.claimTrial(options)` asks once for the document of that trial and installs it like an activation, returning the loaded license. While the store has not created the trial it rejects with `trial_pending` (status 404): call it again on your own schedule (every few seconds while the person is on the store, then from a job while the request is less than a day old). Without a pending request it is `invalid_config` (`trialUrl`).
- The key of a trial requested from the product only activates this instance (`trial_instance_mismatch` elsewhere), and the trial never works offline until it is bought or converted.

## Activation codes

A vendor or a manager of the customer creates an activation link for a license; the page of the link shows a short code (`ABCD-EFGH`) and, when the product declared its scheme, a deep link `{scheme}://activate?code=...&server=...`.

- `Marquekey.redeemActivationCode(options, code)` activates this instance with the code and returns the loaded license. The code is normalized (spaces and dashes removed, upper case) and only its hash travels in the signed request; the license key never reaches the instance, and a key the instance had before is forgotten. A code that does not exist, expired or was used rejects with `activation_code_invalid` (status 422) without saying which; the other rejections of `activate` (for example `instance_limit_reached`) come as they are and leave the code usable. An empty code or no `server` is `invalid_config`.

## Installing from tarballs

Until the packages are on npm, `bun tools/pack-sdk.ts <dir>` (in the Marquekey repository) writes `marquekey-contracts`, `marquekey-format` and `marquekey-sdk` tarballs, version `0.0.0-<commit>`, into `<dir>`. They are the same compiled ESM build with declarations that npm will publish; the only external dependency is `zod`. Copy them into the app (for example `vendor/`) and depend on the three:

```json
{
  "dependencies": {
    "@marquekey/contracts": "file:vendor/marquekey-contracts-0.0.0-abc1234.tgz",
    "@marquekey/format": "file:vendor/marquekey-format-0.0.0-abc1234.tgz",
    "@marquekey/sdk": "file:vendor/marquekey-sdk-0.0.0-abc1234.tgz"
  },
  "overrides": {
    "@marquekey/contracts": "file:vendor/marquekey-contracts-0.0.0-abc1234.tgz",
    "@marquekey/format": "file:vendor/marquekey-format-0.0.0-abc1234.tgz"
  }
}
```

npm resolves the internal dependencies of the SDK from the tarballs on its own; Bun needs the `overrides`.

## Testing an integration: `@marquekey/sdk/testing`

A kit for the integration tests of a product, without a Marquekey server or database. Test keys only: nothing it signs is accepted by a build that trusts the real roots.

`TestSigner.create({ product, mode?, clock? })` creates a root and an issuer certificate in memory:

- `product` and `mode` as given; `publicKey`: the root, to pass as `publicKey` to `Marquekey.load`.
- `signLicense({ instance, licenseId?, plan?, customer?, customerName?, features?, limits?, issuedAt?, expiresAt?, graceSeconds?, contractEndsAt?, term?, metadata?, server?, request? })`: a signed bundle for the instance `instance` (`license.instance.id`), to install with `license.installBundle`. Defaults: issued now, 30 days of life, 14 days of grace, no features, no limits.
- `signManifest({ release, slug, channel, version, publishedAt, issuedAt?, expiresAt?, files })`: a signed artifact manifest bundle; `files` lists each `{ path, size, sha256 }`.
- `issuer` is the id of the current issuer certificate; `rotateIssuer(sub?)` replaces it and `revokeIssuers(subs, { seq, at? })` signs a revocation list.

`FakeServer.start({ product, mode?, clock?, licenses? })` serves the instance protocol (activate, activation codes, refresh, heartbeat, deactivate, revocations, trial claim, floating leases, releases and downloads), the trial offer, the branding and the public links on `127.0.0.1` on a free port. `licenses` maps license keys to the same fields as `signLicense` (without `instance`).

- `url`, `product`, `publicKey` and `signer` (its `TestSigner`): pass `url` as `server` and `publicKey` as `publicKey`. `now` is the clock of the server in seconds, moved by `skewSeconds`.
- `licenses`: the keys it accepts; change an entry and set `changed` to `true` so the next refresh gets a new document. `sign(instance, changes?)` signs a document for an instance with the first license and `changes`.
- `serverStatus` and `reason`: what the server answers on refresh and heartbeat (`revoked` drops the license). `renewAfterSeconds` sets the `renewAfter` it answers, and `revoke(subs, seq)` publishes a revocation list that `revocation` holds.
- `epochOf(licenseId)` and `isDeactivated(licenseId)`: the state of the activation of a license. `forget()` drops every activation and floating seat, as a server that lost them. `acceptEpoch(licenseId, epoch)` moves the live activation of a license to that epoch, as the vendor accepting a restored copy in the panel.
- `answerOffline(request)`: the answer file for an `offlineRequest`. A deactivation request has no answer file: it checks the signature, the activation, the `epoch` and that the nonce was not used before, marks the activation deactivated and returns the license id it deactivated.
- `trial` (`{ available, days }`): what it answers to `trialAvailable` and `trialUrl`. `approveTrial(url, license?)` plays the store for a URL from `trialUrl`: it registers the trial so the next `claimTrial` gets a trial document, and returns the license key the customer would receive by email.
- `issueActivationCode(code, licenseKey?)`: registers a code for `Marquekey.redeemActivationCode`, for `licenseKey` or the first license.
- `pool` and `leaseSeconds`: with `pool` set, the licenses are floating with that many seats and documents of `leaseSeconds` without grace; deactivating gives the seat back.
- `publishRelease({ slug, files, channel?, version?, publishedAt?, issuedAt?, expiresAt?, release? })` signs a release whose `files` maps each path to its content, for `license.checkUpdate({ slug, channel? })` and `license.download(path, { to })` (see `/downloads/auto-update` in the docs). `yankRelease(release)` takes it out of the latest answer and `tamperFile(release, path, change)` changes the bytes it serves. `latestRequests` lists the latest release queries, `downloadUrl` replaces the signed download URL and `stallFiles` serves only the first byte of each file.
- `branding` and `links`: what it answers on the public branding and links routes (`null` is 404); `brandingRequests` and `linksRequests` list those requests.
- `hangs` (no answer), `dropped` (routes whose connection is cut before the answer), `lost` (routes whose answer is computed and then cut), `hold(route)` (holds the next answer of a route until the returned function is called) and `canned` (a fixed `{ status, body?, headers? }` answer per route): a server that is down or misbehaves.
- `calls` and `received(route)`: the requests it received. `close()` stops it.

```ts
import { Marquekey } from "@marquekey/sdk";
import { FakeServer } from "@marquekey/sdk/testing";

const server = await FakeServer.start({
  product: "prod_acme",
  licenses: { "mk_lic_test_example": { plan: "plan_pro", features: ["sso"], limits: { seats: 5 } } },
});
const license = await Marquekey.load({
  product: "prod_acme",
  publicKey: server.publicKey,
  server: server.url,
  storage: Marquekey.memoryStorage(),
  autoRefresh: false,
});
await license.activate("mk_lic_test_example");
license.has("sso");
await server.close();
```

## License screen: `@marquekey/sdk/ui`

- `licenseScreenHandler(license, { authorize, brand?, links?, locale? })` returns `(request: Request) => Promise<Response>` (Hono, Next.js route handlers, Bun, Deno; on Node wrap it with an adapter). It serves a page with inline CSS and no JavaScript. `authorize(request)` is mandatory and runs on every request, GET and POST; without it the call throws `ui_authorize_required`. POSTs also need a same-origin `Origin`.
- `<LicenseScreen license authorize />` is the React version: it renders nothing until `authorize()` answers `true` and checks it again before each action. `@marquekey/sdk/ui` imports `react`, so install it even if you only use the handler.
- Both show the state of this installation, let the customer paste a key, deactivate, generate an offline request and install the response. The brand comes from `brand: { name, logoUrl, accent }`, then from `license.branding`; `links` overrides `portalUrl`, `storeUrl` and `supportUrl`. The language is the browser one (`en`, `es`, `pt-BR`).
