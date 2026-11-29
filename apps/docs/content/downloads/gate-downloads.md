---
title: Gate downloads behind a license
description: Publish a release, decide which licenses may download it and deliver it from the instance, the portal, your own site or a public channel.
---

Marquekey can hold the installers and updates of your product and hand them out only to licenses that meet a rule you set. The files live in your storage, and a download is always a short lived signed URL for one file.

## What you need

- The capability `distribution.artifacts` on the server.
- File storage. `local` keeps the files in the data volume of the server and is the default on a self-hosted server. `s3` uses any S3 compatible bucket. Only an owner with a signed-in session sets it:

```json request PUT /v1/artifact-storage
{ "kind": "s3", "config": { "region": "us-east-1", "bucket": "my-releases" }, "credentials": { "accessKeyId": "AKIAEXAMPLE", "secretAccessKey": "example-secret-access-key" } }
```

Then call `POST /v1/artifact-storage/verify`. It writes, reads and deletes a test object. A bucket that is not verified answers `artifact_storage_unverified`, and switching to a bucket that does not hold the files of existing releases answers `artifact_storage_in_use`: copy the bucket with your own tools, keep the object keys and verify again. Uploads from the dashboard go through your server, which streams them to the bucket after it checks their size and sha256, so the dashboard needs no CORS rule on the bucket. A presigned upload from CI or a script needs no CORS rule either; only a browser page of your own that uploads straight to the bucket needs one that allows `PUT` from its origin with the header `x-amz-checksum-sha256`.
- An API key with the scope `artifacts:write` to publish and `artifacts:read` to deliver. A key of a reseller never gets `artifacts:write`.

## Publish a release

A release is one artifact (`slug`), one `channel` and one `version`, with its files and its access rule.

1. Create it. It starts as a draft.

```json request POST /v1/artifacts
{ "productId": "prod_01J0000000000000000000000", "name": "Server", "slug": "server", "channel": "stable", "version": "2.4.1", "notesMd": "Fixes the importer.", "access": { "states": ["valid", "grace"], "plans": [], "features": [], "public": false, "includeTrials": false } }
```

2. Declare each file with its exact size and sha256, one per platform (`linux-amd64`, `darwin-arm64` and so on).

```json request POST /v1/artifacts/{id}/files
{ "platform": "linux-amd64", "filename": "app-linux-amd64.tar.gz", "contentType": "application/gzip", "size": 1048576, "sha256": "0000000000000000000000000000000000000000000000000000000000000000" }
```

3. Upload the bytes with the `upload` target of the response, sending every header in `upload.headers`. With `s3` it is a presigned `PUT` to the bucket that signs the header `x-amz-checksum-sha256` with the sha256 you declared: the bucket refuses a `PUT` without that header or with other bytes, so the object can never differ from the manifest, even if the URL is used again before it expires. With `local` it is `PUT /v1/artifacts/{id}/files/{fileId}/content` on your server, and it needs your API key. That route also takes the file of an `s3` storage, which is how the dashboard uploads: the server checks the bytes and then stores them in the bucket. On that route a file whose size or hash differs from what you declared is rejected with `artifact_upload_mismatch` and is not stored. With either storage, a file whose size differs is never published (`artifact_not_ready`).
4. Publish with `POST /v1/artifacts/{id}/publish`. It needs every file uploaded (`artifact_not_ready` otherwise) and signs the manifest of the release. A certificate of the issuer without the capability `artifact.sign` answers `issuer_capability_missing`: rotate the issuer of the mode and publish again.

The same channel, artifact and version cannot be created twice (`artifact_exists`).

To withdraw a release, `POST /v1/artifacts/{id}/yank` with an optional `reason`. Its manifest stops being served and its downloads answer `artifact_yanked`. `POST /v1/artifacts/{id}/purge` then deletes the files of a withdrawn release.

## The access rule

The rule is a closed list of data, never logic:

```json
{ "states": ["valid", "grace"], "plans": [], "features": ["sso"], "public": false, "includeTrials": true }
```

- `states` are the license states that may download: `valid`, `grace` and `expired`. The default is `valid` and `grace`.
- `plans` and `features` combine with and between the two lists and with or inside each list. An empty list means no restriction.
- `includeTrials` lets trial licenses in. Without it a trial never downloads.
- `public: true` lists and serves the channel without a license.
- `publishedBefore: "contract_end"` together with `expired` in `states` lets a license whose contract ended keep downloading the releases published before it ended.

The server evaluates the rule against the current terms of the license, not against the document the instance holds, in the same query that builds the URL:

| State in the rule | License on the server |
|---|---|
| `valid` | Active and before `contractEndsAt`, or perpetual |
| `grace` | Active and between `contractEndsAt` and `contractEndsAt` plus the grace |
| `expired` | Active and after the grace |
| never | Suspended or revoked, in any channel that is not public |

A license that does not meet the rule gets 403 `artifact_not_licensed`. The body names the failed rule in `missing` (`license`, `standing`, `state`, `plan`, `feature`, `trial` or `published_before`) and carries `upgradeUrl`, the buy or store link of the product when it has one.

## Four ways to deliver

| Who | Route | Credential |
|---|---|---|
| The instance of a license | `GET /v1/instance/artifacts`, `GET /v1/instance/artifacts/latest` and `POST /v1/instance/artifacts/{fileId}/download` | Signature of the instance. The SDK does it, see [Auto-update with a signed manifest](/downloads/auto-update) |
| The customer in the portal | `GET /v1/portal/licenses/{id}/downloads` and `POST /v1/portal/artifact-files/{fileId}/download` with `licenseId` in the body | Session of the customer |
| Your own site or CI | `POST /v1/artifact-files/{fileId}/download` with an optional `licenseId` | API key with `artifacts:read` |
| Anyone, for a public channel | `GET /v1/public/products/{slug}/artifacts/manifest?artifact=&channel=&platform=&mode=` and `POST /v1/public/products/{slug}/artifact-files/{fileId}/download?mode=` | None, rate limited by IP |

Every download route answers `{ "url": "...", "expiresAt": "..." }`.

- The Downloads screen of the portal is on only when the product has the switch "Downloads in the portal" on, and it needs the Client Portal. With it off the portal routes answer `portal_disabled`.
- The route for your own site does not evaluate the access rule: you decide who gets the link. Without `licenseId` the download is logged with no license and `via = api`.
- The public manifest needs `artifact` (the slug) and `mode` is `live` unless you pass `test`. A channel that is not public answers 404 there.

## URLs and limits

The URL of a file is signed and lasts `artifacts.urlTtlSeconds` seconds (see the table below). With `s3` it is a presigned URL of the bucket, so the traffic does not go through your server. With `local` the server streams the file and the signature covers the file, the vendor, the expiry and the id of the download, never the license.

These settings keep it modest, all with a default and a range:

| Setting | Default | Range |
|---|---|---|
| `artifacts.urlTtlSeconds` | 300 | 30 to 3600 |
| `artifacts.downloadsPerLicensePerHour` | 60 | 1 to 1000 |
| `artifacts.publicPerIpPerMinute` | 30 | 1 to 1000 |
| `artifacts.maxFileBytes` | 2 GiB | 1 MiB to 20 GiB |
| `artifacts.manifestDocumentDays` | 30 | 1 to 400 |
| `artifacts.downloadLogRetentionDays` | 180 | 30 to 730 |

Going over the per license or per IP limit answers 429 `rate_limited`.

## Variants per reseller

A file can carry `resellerId` so a license issued by that reseller gets its own build, and the manifest of that license lists its files in place of the files of the vendor for the same platform. Only you upload and sign variants: build it in your CI, upload it with your key and attach it to the same release. This needs the capability `resellers.issuers` as well. If the license was issued by a reseller and no variant exists for its platform, the build of the vendor is delivered.

## Next

- [Auto-update with a signed manifest](/downloads/auto-update)
- [Registry recipe with short lived pull tokens](/downloads/registry-recipe)
- [Resellers with their own server](/guides/resellers-own-server)
