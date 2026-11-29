---
title: Air-gapped networks with a relay
description: Serve every instance of an isolated network through marquekey-relay, move its requests in batch files and keep long documents in force.
---

One request file per machine works for a few machines (see [Offline and air-gapped](/guides/offline-and-air-gapped)). For a whole isolated network, run `marquekey-relay` inside it. The instances talk to the relay as if it were your server, the relay collects their requests, and an operator carries one batch file out and the answer back in.

Batches and relays need an Enterprise license with `activations.airgapped`. Without it, single request files keep working, a batch that only renews or deactivates existing activations is still answered, new activations of a batch fail with `feature_not_licensed` on their line, registering a relay is refused, and a relay keeps serving the documents it already imported.

## What the relay is

- A single binary with no database: it keeps its state in a folder (`--state`, or `MARQUEKEY_RELAY_STATE`, `/var/lib/marquekey-relay` by default). Each server release attaches it for Linux (`amd64`, `arm64`), with `SHA256SUMS` and a Sigstore bundle per file. There is no published image: to run it in a container, build one from `apps/relay/Dockerfile`.
- It has no key that signs documents and cannot issue a license. Its own key only identifies it and signs the batches it exports, so your server knows which relay they come from. The key is hybrid post-quantum, `mldsa65-ed25519`: ML-DSA-65 and Ed25519 sign together and both must verify. The signature of a batch uses the domain `relay-batch:v1`, so it cannot be mistaken for any other signature.
- It needs a Go runtime with ML-DSA-65 (Go 1.27 or later, and not built with `GOFIPS140=v1.0.0`). Without it every command that reads the key fails with a message that says so, and nothing is signed or changed. A compromised relay can at most withhold documents, and the instances move to grace, or replay an old one, which the SDK never accepts in place of a newer document.

## Set it up

Before you carry the binary into the isolated network, check its checksum and its signature, made by the release workflow of `marquekey/marquekey`:

```
sha256sum --check --ignore-missing SHA256SUMS
cosign verify-blob --bundle marquekey-relay_linux_amd64.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/marquekey/marquekey/\.github/workflows/release\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com marquekey-relay_linux_amd64
```

1. In the isolated network, create the state and the key of the relay. It writes the key to `relay.key` in the state folder, with mode `0600`, and prints the public key:

```
marquekey-relay init
```

`relay.key` holds the seed of the key, 86 characters. Keep it in the relay and never copy it out. The public key is the one line `init` prints, 2646 base64url characters with no `mk_pub_` prefix, and it is the only thing that leaves the network. Running `init` again prints the same public key and does not replace the key.

2. On your server, register the relay with `POST /v1/relays`: `productId`, a `name`, the `publicKey` that `init` printed (paste it in full, without a prefix) and, optionally, `licenseIds` to serve only those licenses. Register it in the mode its instances use.
3. Download its configuration with `GET /v1/relays/{id}/config`, carry the file into the network and install it:

```
marquekey-relay configure relay-config.json
```

4. Start it with a TLS certificate the instances trust. The SDK only talks `https`, or `http` to `localhost`:

```
marquekey-relay serve --tls-cert relay.crt --tls-key relay.key
```

It listens on `:8443` unless you pass `--listen`.

5. Point the instances at the relay: set `server` in the configuration of your product, call `setServer`, or let the customer save the address in the license screen, under **License server**.

Registering a relay and reading its configuration need the scope `activations:write` and `activations:read`, or a member with `licenses:operate`.

## The cycle

1. **Activate.** The first `activate` of an instance fails with `activation_queued` (409): the relay keeps the request. After the next import, calling `activate` again returns the license.
2. **Export.** `marquekey-relay export requests.mkbatch` writes the pending requests, which carry the usage counters of each instance, in a file signed by the relay. Without a file name it writes to standard output.
3. **Answer.** On a machine with network access, upload the file with `POST /v1/airgap/batches` and `productId` and `file` (the text of the file), then download the answer with `GET /v1/airgap/batches/{id}/result`. Each request is processed on its own, with the same rules as a single request file: a request that fails does not stop the others, and its line carries the error code. Uploading a batch needs the scope `activations:write`; reading it, `activations:read`.
4. **Import.** Carry the answer back and run `marquekey-relay import answer.mkbatch`. Each instance gets its new document on its next call to the relay, every `airgapped.relayRenewSeconds` (3600 seconds by default, from 60 to 86400).

The customer can also upload a batch from the Client Portal when offline activation is on for the portal.

## Pending requests

- The relay keeps one pending request per instance. While a request is exported and has no answer, the relay keeps it and answers every call of that instance with `req`, the fingerprint of that request. The SDK remembers it, so the document that comes back is accepted as the answer to a request of this instance. A newer request of the instance waits for the next export, and a deactivation replaces both.
- If an export file is lost, `marquekey-relay export --all` exports again the requests that have no answer yet.
- A request lives `offline.requestMaxAgeSeconds` (604800 seconds by default, from 3600 to 604800). `marquekey-relay status` lists the pending requests and warns about those older than `airgapped.relayWarnSeconds` (432000 seconds by default, from 3600 to 604800). An export drops the requests that expired, and the instance is told on its next call, so it signs a new one.
- A relay keeps up to `airgapped.relayMaxInstances` instances and queued activations (10000 by default, from 100 to 1000000). Importing a deactivation frees its place.

## Root rotation

The relay trusts the roots of the configuration you installed. After you add or promote a root, the server signs the documents of the instances that run the new version of your product with the certificate of the new root, which the relay cannot check yet. `marquekey-relay import` does not keep those documents: it fails with how many it rejected and the next step, and `marquekey-relay status` repeats the error until the relay is configured again. Download the configuration again with `GET /v1/relays/{id}/config`, run `marquekey-relay configure`, and export again. Meanwhile the instances keep their current document, their next request leaves with the next export, and its answer is kept.

## Batch files

A `.mkbatch` has one request per line: the token, a JSON string, or `{ "request": "...", "borrowSeconds": n }`. A batch carries up to `airgapped.batchMaxRequests` lines (1000 by default, from 10 to 10000), counted before repeated requests are merged; a longer one fails with `batch_too_large`. A line that cannot be read fails with `invalid_request` on its own. The answer has one line per distinct request with `requestHash`, `ok` and the `bundle` or the error `code`. The server keeps only the answer, never the uploaded file. A request is larger than a QR code can carry, so batches have no QR lines.

## Long documents

A machine behind a relay is renewed only when someone carries the files, so its documents need to last. The plan sets `offlineDocumentSeconds`, up to `issuer.maxDocumentDays` on any edition, and with `activations.airgapped` up to `airgapped.documentMaxSeconds` (31536000 seconds by default, from 86400 to 94608000), never past the lifetime the certificate of the issuer allows. `GET /v1/plans/{id}/offline-life` shows the effective life of a plan and what bounds it.

## Floating licenses

A floating license behind a relay is not renewed by itself. A machine that never reaches your server needs a borrowed seat: see [Floating licenses](/guides/floating-licenses#offline-machines).

## Errors

| Code | Meaning |
|---|---|
| `activation_queued` (409) | The activation waits in the relay. Export, answer and import, then activate again |
| `batch_too_large` (413) | The batch has more lines than `airgapped.batchMaxRequests` |
| `feature_not_licensed` (403) | A new activation in a batch, or a new relay, without `activations.airgapped` |

## Next

- [Offline and air-gapped](/guides/offline-and-air-gapped)
- [Floating licenses](/guides/floating-licenses)
- [Grace and server outages](/guides/grace-and-server-outages)
