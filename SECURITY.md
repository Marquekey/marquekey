# Security

## How to report a vulnerability

Write to **security@marquekey.com** or use GitHub's private vulnerability reporting (the repo's "Security" tab, "Report a vulnerability"). Do not open a public issue, pull request or discussion.

Include the affected version, the steps to reproduce it, the impact you see and, if you can, a minimal proof of concept. Never test against third-party installations or against Marquekey's cloud with other vendors' data.

## What to expect

- A response within 72 hours confirming we received the report, with a first analysis.
- Coordinated disclosure: we publish the advisory and the fix within 90 days of the report, or sooner if the fix has already shipped. If more time is needed, we agree on it with you.
- Credit in the advisory, if you want it.
- There is no paid bug bounty for now.

## Scope

- The server (`marquekey/server`, `marquekey/root` and the installer).
- The SDKs (`@marquekey/sdk`, `marquekey.com/go` and the Python SDK).
- The signed license format and its reference verifiers (`packages/format`).
- The CLI (`marquekey`).

Out of scope are third-party services (Stripe, email providers, registries) and attacks that require administrator access to the server machine.

## Supported versions

| Version | Fixes | Security fixes |
|---|---|---|
| Latest minor version | Yes | Yes |
| Previous minor version | No | Yes |
| Older | No | No |

The server, the images and the CLI share a version. The SDKs and `@marquekey/format` are versioned separately under the same policy.

## Exposed keys

If a key or secret appears in the public history, it is rotated before anything else and announced here. History is not rewritten.

## Published packages

The "Supported versions" policy applies to every published package: the latest minor version receives fixes and the last two minor versions receive security fixes.

| Package | Channel | Version | How a fix ships |
|---|---|---|---|
| `@marquekey/format`, `@marquekey/contracts` and `@marquekey/sdk` | npm | The same for all three (versions are pinned together) | Published to npm with provenance |
| `marquekey` and `@marquekey/cli` (launcher) and `@marquekey/cli-<os>-<arch>` | npm | The binary's version | The `cli/vX.Y.Z` tag publishes the signed release and the `npm` workflow publishes the packages with that same binary |
| `marquekey.com/go` and `marquekey.com/go/format` | Go | The same for both | The `packages/sdk-go/vX.Y.Z` tag and the `packages/sdk-go/format/vX.Y.Z` tag on the same commit |

- A breaking change in any of these packages bumps the major version and is announced in the "Breaking" section of the release and in the package's `CHANGELOG.md`.
- Security fixes are announced in the "Security" section of the release and in the affected package's `CHANGELOG.md`, with a GitHub security advisory.
- A published version is never deleted or replaced. If it ships a serious vulnerability, the fix is published and the version is marked as deprecated on npm (`npm deprecate`) or with `retract` in the Go module's `go.mod`.
