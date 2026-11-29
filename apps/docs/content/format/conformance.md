---
title: Conformance guide
description: Write a verifier for the license format in any language and prove it passes the vectors.
---

You can verify Marquekey licenses in any language without using an SDK. Implement the [specification](/format/spec), then prove it with the [vectors](/format/vectors).

## 1. Implement from the specification

The specification is self-contained: it defines the documents, the trust chain, the verification procedure, the errors and the exact output for each kind of input. Read these parts first:

- The strict JSON and base64url rules (section 3). Ordinary parsers accept inputs that must be rejected.
- The composite signature (section 4.1): both the ML-DSA-65 half and the Ed25519 half must verify, and you always check both. Reject small order keys and non canonical signatures in the Ed25519 half before verifying.
- The order of the checks (section 8.2), because it decides which error code you report.
- Appendix B, with the pitfalls found by people who implemented it from the text.

Never verify a license with a JWT library alone. The specification forbids it.

## 2. Speak the runner protocol

Your verifier is a program that reads one JSON object per line on standard input and writes one JSON object per line on standard output:

```json
{"id":"errors/crit","kind":"bundle","input":{"bundle":"mkb1~...","product":"prod_vectors","roots":["mk_pub_live_..."],"leafTyp":"license+jwt","now":1792400000}}
```

```json
{"id":"errors/crit","result":"error","code":"crit_present"}
```

The kinds are `bundle`, `request`, `canon`, `composite` and `revocation`. A `composite` vector gives a public key, a domain, a message and a signature and expects `valid` or the error code. The runner waits for each answer before it sends the next line, never sends the expected result, and gives each vector 2 seconds. Diagnostics go to standard error. Section 14 of the specification has the exact rules.

## 3. Run the vectors

```bash
marquekey conformance ./my-verifier
marquekey conformance --categories valid,grace,expired,errors,revocation,composite ./my-verifier
marquekey conformance ./my-verifier --dev-root-command ./my-verifier-dev
```

- The vectors are embedded in the command; `--vectors <dir>` uses a folder you downloaded (see [Test vectors](/format/vectors)).
- Flags go before your executable; everything after it goes to your verifier.
- Vectors marked `build: "dev-root"` need the development build of your verifier, given with `--dev-root-command`. Without it they are reported as skipped and the run does not conform.
- The report has one line per category, the differences of each failed vector and a summary. The exit code is 0 when everything passes, 12 when a requested category fails and 2 for a usage error. Add `--json` for CI.

## 4. Choose your scope

| Scope | Categories it must pass |
|---|---|
| `verify` | `valid`, `grace`, `expired`, `errors`, `revocation`, `composite`, and `artifacts` if you verify artifact manifests |
| `full` | all of the above plus `requests` |

## 5. Get listed

Publish your verifier image pinned by digest and open a pull request that adds a manifest to `apps/docs/content/sdks/`. The format is on the [SDKs page](/sdks). A person runs your image against the vectors before the pull request is merged.
