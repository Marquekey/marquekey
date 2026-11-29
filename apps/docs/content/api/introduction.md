---
title: API introduction
description: Authenticate, choose a mode, handle errors and retries when calling the Marquekey API.
---

The API lives under `/v1` of your server and speaks JSON. The reference pages of this section are generated from the OpenAPI document of the same build, so they always match the server you run.

## Authentication

Send a secret API key as a bearer token:

```bash
curl https://licenses.marquekey.com/v1/licenses \
  -H "Authorization: Bearer mk_sk_test_..."
```

The key decides the mode. A test key only sees test data and a live key only sees live data. Some routes need a signed-in dashboard session instead of a key; their reference says so under Access.

## Errors

Errors use the `application/problem+json` format:

```json
{
  "code": "license_suspended",
  "message": "The license is suspended",
  "docUrl": "https://docs.marquekey.com/errors/license_suspended",
  "nextStep": "Contact the vendor to resume it"
}
```

Branch on `code`, never on `message`. See the [API error codes](/errors/api-errors).

## Retries

Operations that create a resource accept an `Idempotency-Key` header, and a few require it. Repeating one of them with the same key and the same body returns the first successful result instead of doing it twice. The key is scoped to your credential, only a `2xx` answer is stored, and the same key with another body answers `idempotency_conflict`. Other writes, such as revoking a license, ignore the header and run again on every retry, so check the state before you repeat them.

## Pagination

Lists return `data` and `nextCursor`. Pass `cursor` and `limit` to get the next page.

## OpenAPI

The machine-readable document is served at `/v1/openapi.json`. It requires a signed-in dashboard session unless the instance setting `docs.public` is on. These docs render it as the API reference, one page per resource.
