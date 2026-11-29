---
title: List your SDK
description: Add the manifest of a verifier you wrote in any language, pass the conformance gate and keep your listing and badge green.
---

The [SDKs page](/sdks) lists every SDK that passes the Marquekey conformance vectors. You get on it with a pull request that adds one manifest file. A person runs your container against the vectors before it is merged.

## Before you open the pull request

1. Implement the [format specification](/format/spec) and prove it locally with `marquekey conformance` (see the [conformance guide](/format/conformance)).
2. Pick the scope you can support:
   - `verify` passes `valid`, `grace`, `expired`, `errors`, `revocation` and `composite`.
   - `full` also passes `requests`, so it activates and refreshes too.
   - Set `artifacts: true` if you verify signed release manifests. It adds the category `artifacts` to what you must pass.
3. Build a container image that speaks the runner protocol: it reads one JSON object per line on standard input and answers on standard output. Besides the license documents, it answers the `composite` vectors: a public key, a domain, a message and a signature of the hybrid signature `mldsa65-ed25519`, where both halves must verify. The image must hold two entry points that run the same code, one for the production root and one for the development root.
4. Push the image to a public registry and note its digest. A tag is not accepted.

## The manifest

Add `apps/docs/content/sdks/<id>.yaml`. The file name must be the `id` plus `.yaml`.

```yaml
id: python-acme
name: marquekey-verify (Python)
language: python
repository: https://github.com/acme/marquekey-verify
license: MIT
maintainers: [acme]
version: 1.3.0
image: ghcr.io/acme/marquekey-verify-conformance@sha256:0000000000000000000000000000000000000000000000000000000000000000
command: ["marquekey-verify-conformance"]
dev_root_command: ["marquekey-verify-conformance", "--dev-root"]
scope: verify
artifacts: false
```

- `id` starts with a lowercase letter and uses lowercase letters, digits and `-`, up to 48 characters.
- `name` is up to 80 characters.
- `language` is up to 32 characters of lowercase letters, digits and `+`, `#`, `.` or `-`, for example `python` or `c++`.
- `version` is a semantic version such as `1.3.0` or `1.3.0-rc.1`, up to 40 characters.
- `repository` is an `https` URL. The SDKs page links it only when it is on `github.com`.
- `maintainers` has at least one name. The ones that are GitHub handles (letters, digits and `-`, up to 39 characters) are the ones Marquekey can mention; any other name is ignored.
- `license` must be one of the OSI approved licenses the validator knows: `Apache-2.0`, `MIT`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `MPL-2.0`, `LGPL-3.0-or-later`, `LGPL-2.1-or-later`, `GPL-3.0-or-later`, `GPL-2.0-or-later`, `AGPL-3.0-or-later`, `EPL-2.0`, `Zlib` or `Unlicense`.
- `image`, `command` and `dev_root_command` are all required for a community SDK. `dev_root_command` starts the same image with the build that accepts the development root, which the dev-root vectors need.
- `official` and `delisted_at` are set by Marquekey. Do not add them: the validator rejects `official: true` on any id that is not a reference SDK.
- Unknown keys are rejected.

## What happens to your pull request

There is no conformance workflow yet. A person reviews the manifest and runs your image against the vectors by hand with `marquekey conformance --categories <your categories>`, so run the same command yourself before you open the pull request. The pull request can be merged after that review.

## Listing and delisting

- Official SDKs come first on the page, then the rest by name.
- The status column of the page and the nightly run that keeps the badge honest are not working yet: every SDK shows `pending` and none is delisted automatically. Until they are rebuilt, an SDK that stops conforming is removed or fixed by pull request.

## Check the manifest before you push

From a checkout of the repository:

```bash
bun apps/docs/tools/build-sdks.ts
```

It validates every manifest and prints how many are valid.

## Next

- [Conformance guide](/format/conformance)
- [Test vectors](/format/vectors)
- [SDKs](/sdks)
