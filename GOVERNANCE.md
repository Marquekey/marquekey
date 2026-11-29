# Governance

## Maintainers

| Person | Role | Scope |
|---|---|---|
| Narciso Nunez ([@narcisonunez](https://github.com/narcisonunez)) | Owner and maintainer | The whole repo; sole reviewer of the `enterprise` folders |

A new maintainer joins by invitation from the owner after sustained contributions, and is added to this table with a pull request.

## Who merges

- Only maintainers merge to `main`, with the required checks green and at least one review from a maintainer other than the author when there is more than one.
- Changes to `enterprise` folders, `LICENSE.md`, `LICENSE_ENTERPRISE.md`, `NOTICE` and the workflows need the owner's review (`CODEOWNERS`).
- In v1 we do not accept external changes to `enterprise` folders ([`CONTRIBUTING.md`](CONTRIBUTING.md)).

## How decisions are made

- Small changes are decided in the pull request.
- Changes to behavior, the public API or the license are proposed first in an issue or in Discussions. If there is no consensus, the owner decides and writes down the reasoning in the issue.
- A maintainer cuts a release from `main` with a `vX.Y.Z` tag (server, images and CLI). Artifacts are signed in CI, never with local keys.

## The format

The signed license format has its own process, so other projects can adopt it without depending on Marquekey:

- Every change is a numbered proposal in an issue with the `format` label, with the normative change in `SPEC.md` and the test vectors that prove it. Without vectors it is not reviewed.
- A proposal stays in public review for 30 days before it is decided.
- The reference verifiers (TypeScript and Go) pass conformance in the same pull request.
- The spec text is under CC BY 4.0, the vectors under CC0 1.0 and the verifiers under Apache 2.0 (the `LICENSE` files in `packages/format`).
