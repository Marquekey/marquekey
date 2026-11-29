# @marquekey/format

The open format of Marquekey signed licenses: a profile of JWT over compact JWS with Ed25519, a trust chain (root, issuer certificate, license), revocation lists, signed requests, QR framing, a state machine (`valid`, `grace`, `expired`) and a suite of test vectors. The reference verifier and signer are written in TypeScript with no runtime dependency in the verifier.

The normative text is [SPEC.md](./SPEC.md). It is written so that a verifier can be implemented in any language from that text and the vectors alone.

Status: the final wording of the licenses below is pending legal review, and so is its governance process (SPEC.md, section 15). The format is called the Marquekey License Format. The package is private until the public release.

## Entry points

The package exports exactly these entries (`package.json`):

| Entry | What it is |
|---|---|
| `@marquekey/format/verify` | Verifier with no dependencies: bundle (`verifyBundle`, `verifyArtifactManifestBundle`, `verifyBrandBundle`), revocation lists (`verifyRevocationList`), signed requests (`verifyActivationRequest`, `verifyRefreshRequest`, `verifyDeactivationRequest`, `verifyTrialRequest`, `verifyTrialClaim`, `verifyIssuerRequest`), the `MK-SIG1` canon (`verifyInstanceRequest`) and the QR decoder (`decodeRequestQr`). Needs WebCrypto Ed25519; QR decoding uses its own RFC 1951 decoder, identical in every runtime: Node 22 or later, Bun, Deno. |
| `@marquekey/format/sign` | Signing for issuers and servers: certificates, licenses, manifests, revocation lists, bundles, requests, the canon and QR requests. Needs WebCrypto Ed25519 and, to encode QR requests (`createActivationQr`, `createRefreshQr`), `CompressionStream("deflate-raw")`. |
| `@marquekey/format/schemas` | Zod schemas of every payload and the constants of the format (only entry that depends on `zod`). |
| `@marquekey/format/verifier-errors` | The error, warning and reason codes of the verifier and their mapping to SDK codes. |

### Every export and its consumer

Consumers in this repository: the license server (`apps/api`), the SDK (`packages/sdk-ts`), the offline root (`packages/root-signing`), the dashboard (`apps/web`), and this package's conformance adapter, vector generator and fuzzer (`conformance/`, `bin/`, `tools/`). An export with no consumer yet is there for the feature named in its row.

| Entry | Export | Consumer |
|---|---|---|
| `/verify` | `verifyBundle` | server, SDK, conformance adapter |
| `/verify` | `verifyArtifactManifestBundle` | conformance adapter; SDK `checkUpdate` and `download` (spec 08) |
| `/verify` | `verifyBrandBundle` | SDK `verifyBrand` (spec 07), offline root tests |
| `/verify` | `verifyRevocationList` | SDK, offline root, conformance adapter |
| `/verify` | `verifyIssuerCertificate` | offline root |
| `/verify` | `verifyActivationRequest`, `verifyRefreshRequest`, `verifyDeactivationRequest` | server, SDK test server, conformance adapter |
| `/verify` | `verifyIssuerRequest` | offline root, conformance adapter |
| `/verify` | `verifyTrialRequest`, `verifyTrialClaim` | conformance adapter; server trials (spec 03) |
| `/verify` | `verifyInstanceRequest`, `readInstanceRequestHeaders` | server (signed `/v1/instance/*` calls), SDK test server |
| `/verify` | `decodeRequestQr` | server (offline uploads), SDK tests, conformance adapter |
| `/verify` | `evaluateDocumentState`, `RECENT_REQS_MAX` | SDK (state on every read, `recentReqs` cap) |
| `/verify` | `isSourceUrl`, `INSTANCE_TARGET_ANCHOR`, `BASE64URL_32_BYTES` | SDK (server URL and stored state checks) |
| `/verify` | `CLOCK_TOLERANCE_SECONDS`, `CLOCK_ROLLBACK_SECONDS`, `FORMAT_LIMITS` | SDK, server, offline root |
| `/verify` | `FormatError`, `RequestError` | server, SDK, conformance adapter |
| `/verify` | types: `BundleVerification`, `BundleVerifierOptions`, `ArtifactManifestVerification`, `ArtifactManifestVerifierOptions`, `ArtifactManifestClaims`, `ArtifactFile`, `BrandVerification`, `BrandVerifierOptions`, `BrandClaims`, `BrandAsset`, `CertificateClaims`, `LicenseClaims`, `LicenseStatus`, `DocumentMemory`, `DocumentStatus`, `StoredRevocation`, `StoredRevocations`, `RevocationListOptions`, `RevocationListVerification`, `VerifierConfig`, `Ed25519Jwk`, the request claims and options (`ActivationRequestClaims`, `ActivationState`, `RefreshRequestClaims`, `DeactivationRequestClaims`, `TrialRequestClaims`, `TrialClaimClaims`, `IssuerRequestClaims`, `IssuerRequestWant`, `InstanceReport`, `RequestChannel`, `VerifiedRequest`, `Verify*Options`), the canon types (`SignedInstanceHeaders`, `VerifiedInstanceRequest`, `VerifyInstanceRequestInput`), the codes (`ExpiredReason`, `FormatErrorCause`, `RequestErrorCode`, `VerifierError`, `VerifierState`, `VerifierWarning`) | server, SDK |
| `/sign` | `signCertificate`, `signRevocation` | offline root (also for the server in simple mode), SDK test server, vector generator |
| `/sign` | `signLicense`, `formatBundle` | server, SDK test server, vector generator |
| `/sign` | `parseBundle`, `parseCompactJws` | server, simulator |
| `/sign` | `verifyCompactJws` | offline root |
| `/sign` | `signArtifactManifest` | vector generator; server releases (spec 08) |
| `/sign` | `signInstanceRequest` | SDK, server tests, vector generator |
| `/sign` | `createActivationRequest`, `createRefreshRequest`, `createDeactivationRequest` | SDK, server tests, vector generator |
| `/sign` | `createActivationQr`, `createRefreshQr` | SDK |
| `/sign` | `instanceRequestFingerprint` | SDK (the `req` of a refresh) |
| `/sign` | `createIssuerRequest` | offline root, vector generator |
| `/sign` | `createTrialRequest`, `createTrialClaim`, `activationCodeHash` | vector generator; SDK trials and activation links (spec 03) |
| `/sign` | `licenseKeyHash` | SDK, server tests, vector generator |
| `/sign` | `requestFingerprint` | vector generator; callers that keep `recentReqs` or `seenHashes` |
| `/sign` | `encodePublicKey`, `decodePublicKey`, `publicKeyToJwk`, `thumbprint` | server, offline root, SDK, dashboard |
| `/sign` | `ONLINE_NBF_BACKDATE_SECONDS`, `OFFLINE_NBF_BACKDATE_SECONDS` | server |
| `/sign` | `FormatError` | server, SDK |
| `/sign` | types: `CertificateClaims`, `LicenseClaims`, `LicenseInput`, `ArtifactManifestInput`, `RevocationClaims`, `RevokedIssuer`, `BundleParts`, `BundleLeafTyp`, `DocumentMode`, `IssuerCapability`, `Term`, `Ed25519Jwk`, `SigningKey` (a key that signs outside WebCrypto, such as a KMS), `InstanceRequestHeaders`, `InstanceRequestFingerprintInput`, `SignInstanceRequestInput`, `CreatedRequest`, `CreatedQrRequest`, `Create*RequestInput`, `CreateTrialClaimInput`, `IssuerRequestWant`, `LicenseCredential`, `RequestKey`, `FormatErrorCause`, `VerifierError` | server, SDK, offline root |

QR encoding is private: only `createActivationQr` and `createRefreshQr` produce QR text. The list of request error codes is not exported; tools read it from the source.

`@marquekey/format/verify` has two builds. The default build ignores a development root and reports the warning `dev_root_ignored`. The development build is selected only with the export condition `marquekey-dev-root` (for example `node --conditions=marquekey-dev-root`), never with an environment variable (SPEC.md, section 11.2).

## Test vectors and conformance

`vectors/v1` has 258 vectors (`index.json`, `keys.json` and one file per vector), and `vectors/brand` has the 31 vectors of `brand+jwt` (SPEC.md, section 13.7). `conformance/` has a runner that executes any verifier as a child process and speaks JSON Lines (SPEC.md, section 14), and `bin/format-verify-cli.ts` is the adapter that exposes the TypeScript verifier with that protocol.

```sh
bun run conformance
```

runs the runner against the TypeScript adapter (and against its development build for the vectors that need it). To test another verifier:

```sh
bun conformance/cli.ts <executable> [args...] [--dev-root-command <executable> [args...]]
```

Options before the executable: `--vectors <dir>`, `--timeout <ms>` (2000 by default), `--filter <id prefix>`. Exit code 0 when every vector passes, 1 when any does not (or is skipped), 2 on a usage error. `bun run vectors:gen` regenerates the vectors from the public seeds; a test checks that the result is byte for byte the committed one.

The Go module `packages/sdk-go/format` has the same verifier and signer, the adapter `cmd/format-verify` (`go build -tags marquekeydev` gives its development build) and the same runner in Go, `cmd/format-conformance`, with the same arguments, report and exit codes. From the repository root, `bun run conformance:format` runs the TypeScript runner against the Go verifier, the Go runner against the Go verifier and against the TypeScript adapter, and checks that both runners print identical reports.

`tools/differential.ts` is a differential fuzzer: it mutates the vectors with a seed (bytes, JSON structure, number lexemes, Unicode, base64url, limits plus or minus one, Ed25519 `S`, `R` and `A`, deflate, splices, verifier options and the stored state: revocation lists of other products, roots or modes, tampered, `recentReqs` and counters, re-signing with the vector keys so that mutations reach the claims), runs the TypeScript and Go adapters as long-lived processes and compares their full replies. `bun run differential:format --count 100000 --seed <seed>` from the repository root; a difference prints the seed, the iteration, the smallest set of mutations that still differs, the input and the command that repeats it. `tools/interop.test.ts` (with `jose`) and the Go module `packages/sdk-go/format/interop` (with `golang-jwt`) check that a standard JWT library verifies the signature of the documents and reads their registered claims, and that it accepts documents this verifier rejects: a JWT library alone never verifies a license (SPEC.md, section 11.1).

## Licenses

| Folder | License |
|---|---|
| `SPEC.md`, `README.md` | Creative Commons Attribution 4.0 International (CC BY 4.0), `LICENSE` in this folder |
| `vectors/` | CC0 1.0 Universal, `vectors/LICENSE` |
| `src/`, `conformance/`, `bin/`, `tools/` | Apache License 2.0, a `LICENSE` file in each folder |

The seeds in `vectors/v1/keys.json` are public and compromised by design: they must not be used for anything but tests.

## Development

```sh
bun run test        # bun test src tools conformance
bun run test:node   # the same under Node
bun run typecheck
```
