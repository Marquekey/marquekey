# Marquekey Open License Format, version 1

Status: draft for the public release. Final legal wording of the licenses is pending review; the format is called the Marquekey License Format (see section 15).

This document specifies a profile of JSON Web Token (RFC 7519) over compact JSON Web Signature (RFC 7515) with the hybrid post-quantum signature `mldsa65-ed25519` (ML-DSA-65 of FIPS 204 and Ed25519 of RFC 8032, both of which MUST verify) for signed software licenses that are verified offline, together with the revocation lists, the signed requests and the test vectors that go with it. It is written so that a verifier can be implemented from this text and the test vectors alone, in any language, without reading any other source.

Copyright the Marquekey authors. This text is licensed under CC BY 4.0. The test vectors are licensed under CC0 1.0. See section 15.

## 1. Introduction

### 1.1 Purpose

A vendor sells software that runs on infrastructure the vendor does not control. The vendor signs a license document. The software, on the customer machine, verifies the document with no network access. This specification defines:

- the signed documents (issuer certificate, license, revocation list, artifact manifest, requests);
- the trust chain (root, issuer certificate, leaf document) and how a verifier checks it;
- how a verifier computes the state of a license from the clock (`valid`, `grace`, `expired`);
- the error codes a verifier reports;
- the test vectors that define correct behavior.

Reading the dates and claims of a license with an ordinary JWT library is possible because the documents are JWTs. Verifying a license with such a library alone is not safe and is forbidden (section 11.1).

### 1.2 Conventions

The key words MUST, MUST NOT, REQUIRED, SHALL, SHALL NOT, SHOULD, SHOULD NOT, RECOMMENDED, MAY and OPTIONAL are interpreted as described in BCP 14 (RFC 2119, RFC 8174) when, and only when, they appear in all capitals.

All text is ASCII except where a section says that a value is an arbitrary UTF-8 string. "Byte" means an octet. Lengths of strings are measured in bytes of their UTF-8 encoding unless stated otherwise. Numbers written like `2^53` are exponentiation. Hexadecimal literals are written `0x...`.

The test vectors in section 13 are normative. When this text and a vector disagree, the vector is the intended behavior and this text has a defect that MUST be reported.

### 1.3 What a conforming verifier is

A conforming verifier implements, at least, the behavior of sections 3 to 10 for the kinds of input defined in section 13.3 (`bundle`, `request`, `canon`, `composite`, `revocation`) and produces, for every vector of `vectors/v1`, the output defined in section 13.4. Anything not stated in this specification is not part of the format; a verifier MUST NOT add acceptance rules that make a vector fail and MUST NOT remove a rejection that a vector requires.

This specification does not define: how a server issues documents, how a server stores activations, how an SDK presents errors to users, or any network protocol other than the signature of requests (section 9.7). Those are properties of the implementation that uses the format.

### 1.4 Normative references

FIPS 204 (ML-DSA), RFC 2119 and RFC 8174 (key words), RFC 3629 (UTF-8), RFC 4648 section 5 (base64url), RFC 7515 (JWS), RFC 7519 (JWT), RFC 7638 (JWK thumbprint), RFC 7800 (proof of possession `cnf`), RFC 8032 (Ed25519), RFC 8259 (JSON).

## 2. Terminology

| Term | Meaning |
|---|---|
| Root | A composite key pair (section 4.1) per product and per mode. Its public key is configured in the verifier. Its private key signs issuer certificates and revocation lists. |
| Issuer | The key pair that signs leaf documents. It is vouched for by a certificate signed by a root. |
| Certificate | A `issuer+jwt` document: the root's signature over the issuer public key, its ceilings and its capabilities. |
| Leaf | A document signed by an issuer: a license, an artifact manifest, a brand document or an emission report. |
| Bundle | A text that carries one certificate, one leaf and optionally one revocation list (section 7). |
| Product | The thing being licensed. Identified by an Id placed in `aud`. |
| Mode | One of `test`, `live`, `dev`. Every root, certificate and leaf has exactly one mode. |
| Instance | One installation of the licensed software. It has a composite key pair; its identity is the thumbprint `jkt` of its public key. |
| Request | A document signed by an instance key, or by a new issuer key (section 9). |
| Verifier | A function from (input, configuration, optional stored state, clock) to a result and a new state to store. It never uses the network. |
| State | The memory a verifier takes and returns between calls (section 8.7). |
| Thumbprint | The RFC 7638 thumbprint of a composite JWK, base64url (section 4.2). |
| NumericDate | An integer count of seconds since 1970-01-01T00:00:00Z, as in RFC 7519, restricted by section 3.1. |
| `now` | The verifier clock reading, a NumericDate. The caller supplies it; a verifier MUST accept it as input so that tests are deterministic. |

## 3. Data types

### 3.1 Primitive types

| Type | Definition |
|---|---|
| Counter | Integer from 0 to 2^53 - 1. |
| NumericDate | A Counter. |
| Duration | A Counter, in seconds. |
| LimitValue | A Counter. |
| Mode | The string `test`, `live` or `dev`. |
| Id | A string of 1 to 128 bytes matching `[A-Za-z0-9_.:-]+`. |
| IssuerId | A string matching `^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$`. |
| ReleaseId | A string matching `^art_[0-7][0-9A-HJKMNP-TV-Z]{25}$`. |
| Feature | A string of 1 to 128 bytes matching `^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$`. |
| LimitKey | Same grammar as Feature. |
| Thumbprint | A string matching `^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$` (43 characters, canonical base64url of 32 bytes). Used for `jkt`, `lkh`, `alc`, `req`, root `kid`, fingerprints. |
| Nonce | A string matching `^[A-Za-z0-9_-]{21}[AQgw]$` (22 characters, canonical base64url of 16 bytes). |
| CompositePublicKey | A string matching `^[A-Za-z0-9_-]{2645}[AQgw]$` (2646 characters, canonical base64url of 1984 bytes). |
| CompositeSignature | A string matching `^[A-Za-z0-9_-]{4497}[AQgw]$` (4498 characters, canonical base64url of 3373 bytes). |
| Sha256Hex | A string matching `^[0-9a-f]{64}$`. |
| Slug | A string matching `^[a-z0-9][a-z0-9-]{0,39}$`. |
| Printable | A string whose bytes are all in 0x20 to 0x7E. |
| JWK | A JSON object with `kty` equal to `AKP`, `alg` equal to `mldsa65-ed25519`, `pub` a CompositePublicKey, and no member `priv`, `d` or `seed`. Other members are ignored. |
| SourceUrl | A string accepted by the grammar in section 3.5. |
| Ceiling features | A list of Feature that either contains no `*` or is exactly `["*"]`. |

A value that has the wrong JSON type for its claim (a string where an integer is required, `null`, an array instead of an object, and so on) is `malformed`. Where a table below says "Id", a string longer than 128 bytes is `too_large` and a string that does not match the grammar is `malformed`; the same pairing applies to Feature, LimitKey and IssuerId.

### 3.2 Fixed limits

These are limits of the format, not settings. Exceeding one is `too_large` unless the table says otherwise.

| What | Limit |
|---|---|
| One compact JWS (UTF-8 bytes of the whole token) | 98304 (96 KiB) |
| Bundle, after trimming (UTF-8 bytes) | 294928: three JWS at the limit, the prefix `mkb1~` and the separators |
| `meta` raw bytes | 4096 |
| `meta` depth | 2 |
| `features` entries | 256 |
| `limits` keys | 64 |
| `usage` keys | 32 |
| `labels` keys | 8 |
| `files` of an artifact manifest | 256 |
| Id, Feature, LimitKey, IssuerId (bytes) | 128 |
| Certificate `name` and license `cus_name` (bytes) | 200 |
| Certificate `cap` entries | 16 |
| Roots configured in a verifier | 8 (more is `invalid_config`; the dev root does not count) |
| Revocation list entries | 500 |
| Revocation entry `kid` (bytes) | 40 |
| `hostname` (bytes) | 253 |
| `version` of a request (bytes) | 64 |
| Label value (bytes) | 64 |
| `email` (bytes) | 254 (`too_large`; a string within the limit that does not match the pattern is `malformed`) |
| `src` and `returnUrl` (bytes) | 2048 |
| Artifact `path` (bytes) | 1024 (`malformed`, not `too_large`: it is part of the install path grammar of section 6.5) |
| Artifact `version` (bytes) | 64 |
| JSON nesting depth | 64 |
| `seenHashes` entries | 10000 (`invalid_config`) |
| `recentReqs` entries of a state | 8 (`invalid_config`) |

### 3.3 base64url

base64url is RFC 4648 section 5 without padding. The alphabet is `A-Z a-z 0-9 - _`. A decoder MUST reject (`malformed`):

- any character outside the alphabet, including `=`;
- a length that is 1 modulo 4;
- unused trailing bits that are not zero (the encoding must be the canonical one: re-encoding the decoded bytes gives exactly the input).

The empty string decodes to zero bytes.

### 3.4 JSON parsing

Every JSON text in the format (JWS header, JWS payload) MUST be parsed with these rules. They are stricter than RFC 8259 so that all implementations agree.

1. The text is UTF-8. Invalid UTF-8 is `malformed`. A leading byte order mark (0xEF 0xBB 0xBF) is `malformed`.
2. The grammar is RFC 8259. Insignificant whitespace is only space, tab, line feed and carriage return. `NaN`, `Infinity`, comments and trailing commas are `malformed`. Anything after the single top-level value, other than whitespace, is `malformed`.
3. Inside strings, a raw character below 0x20 is `malformed`. Escapes are the RFC 8259 ones only. A `\u` escape of an unpaired surrogate (a high surrogate not followed by `\u` plus a low surrogate, or a lone low surrogate) is `malformed`. `\u0000` is allowed.
4. Duplicate member names in one object are `malformed`. Names are compared after unescaping, so `"a"` and `"\u0061"` are duplicates.
5. The top-level value of a header and of a payload MUST be an object; otherwise `malformed`.
6. Depth: the top-level object has depth 1; each nested object or array adds 1. A depth greater than 64 is `malformed`. Exactly 64 is accepted.
7. A JSON number is accepted by the syntax (`-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?`), but wherever this specification requires an integer (Counter, NumericDate, Duration, LimitValue, `seq`, `epoch`, `msv`, `size`, `pub`, `ver`, `at`), the lexeme MUST match `0|[1-9][0-9]*` exactly and its value MUST be at most 2^53 - 1. `1.0`, `1e3`, `-0`, `+1`, `01` and `9007199254740993` are `malformed` in those places. A number in a claim the format does not define, or inside `meta`, is accepted whatever its lexeme and is otherwise ignored.
8. A claim that is present with the JSON value `null` has the wrong type and is `malformed` (for optional claims too).
9. Sizes of values (`meta`, tokens, bundle) are measured on the text exactly as it appears, never on a re-serialized value. In particular the size of `meta` is the number of bytes of the UTF-8 text from its opening `{` to its closing `}` inclusive, whitespace inside included, as it appears in the decoded payload.

Unknown members of a header are not ignored (section 5.2). Unknown members of a payload are ignored, except as stated for a particular document.

### 3.5 SourceUrl grammar

`src` (license) and `returnUrl` (trial request) are SourceUrl. A string is a SourceUrl if and only if it is at most 2048 bytes and the whole string matches:

```text
^(https://[a-z0-9-]+(\.[a-z0-9-]+)*|http://(localhost|127\.0\.0\.1|\[::1\]))(:[1-9][0-9]{0,4})?(/[A-Za-z0-9._~-]+)*$
```

and, when a port is present, the port is at most 65535. So: scheme `https`, or `http` only for the literal hosts `localhost`, `127.0.0.1` and `[::1]`; lowercase host; no credentials, query, fragment, backslash, percent sign or `@`; no port with a leading zero; optional path of segments of `[A-Za-z0-9._~-]` with no trailing slash. A verifier MUST NOT use a URL library of its runtime instead of this grammar.

For `src` of a license there is one more rule: the text `src` followed by `/` MUST NOT contain `/v1/instance/` (it would break the signature target of section 9.7).

## 4. Keys and signatures

### 4.1 The composite signature

There is one signature algorithm, with the identifier `mldsa65-ed25519`. A signature is made by two algorithms over the same message, and it is valid only if both halves verify.

| Piece | Content | Bytes | base64url characters |
|---|---|---|---|
| Public key | `pk_mldsa65 (1952) \|\| pk_ed25519 (32)` | 1984 | 2646 |
| Private key | `seed_mldsa65 (32) \|\| seed_ed25519 (32)` | 64 | 86 |
| Signature | `sig_mldsa65 (3309) \|\| sig_ed25519 (64)` | 3373 | 4498 |

ML-DSA-65 is the pure variant of FIPS 204 (not pre-hash) with an empty context. Ed25519 is RFC 8032. The signature of ML-DSA-65 is hedged, so two signatures of the same message differ; a verifier never compares signature bytes, it verifies them. A private key is stored as the two seeds and the public key is derived from them.

**The signed message.** Both halves sign the same bytes: `UTF-8("mldsa65-ed25519\n" + domain + "\n") || message`. The identifier and the domain are inside what is signed, so a half presented alone, or a signature of another domain, does not verify. The domains are a closed list, none of them contains a line feed and none is a prefix of another:

| Domain | The message |
|---|---|
| `jws:v1` | The ASCII bytes of the signing input of a JWS: `base64url(header) "." base64url(payload)` (section 5.1). Every signed document and request uses it; the `typ` is inside the signed header and tells the types apart. |
| `instance-request:v1` | The `MK-SIG1` canon of section 9.7. |
| `relay-batch:v1` | The canon of a signed batch of an air-gapped relay. It is not part of this specification. |
| `root-file:v1` | The canonical JSON of a root file, without its `sig`. It is not part of this specification. |
| `key-proof:v1` | 32 random bytes chosen by a server, signed by a key kept in an external service to prove that the key is present. It is not part of this specification. |

A domain outside this list is `invalid_config`.

**Verification.** Given a public key, a domain, a message and a signature, a verifier performs these steps and reports the first failure:

1. If the public key is not exactly 1984 bytes, or the signature is not exactly 3373 bytes: `malformed`.
2. Apply the Ed25519 checks below to `pk_ed25519` and to `sig_ed25519`. If a check fails the Ed25519 half is invalid.
3. Verify both halves over the message of this section. A verifier MUST evaluate both, without stopping at the first one that fails, so that the result never depends on the order. If either is invalid: `bad_signature`.

**Ed25519 checks.** Ed25519 is verified with the group equation without cofactor (`[S]B = R + [k]A`). Libraries differ on non-canonical encodings and on small-order points, so a verifier MUST apply the following checks before the library call. Let `A` be the 32-byte Ed25519 public key and `R` the first 32 bytes of the 64-byte Ed25519 signature, `S` the last 32 bytes.

1. `A` and `R` are canonical: reading the 32 bytes as a little-endian integer and clearing bit 255, the value `y` MUST satisfy `y < p`, where `p = 2^255 - 19`.
2. `A` and `R` are not small-order points: with bit 255 cleared, `y` MUST NOT be any of these five integers: `0`, `1`, `p - 1`, `0x05fc536d880238b13933c6d305acdfd5f098eff289f4c345b027b2c28f95e826`, `0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7` (big-endian notation for the last two). This covers the eight canonical torsion points and the two non-canonical encodings with `x = 0` and the sign bit set.
3. `S`, read as a little-endian integer, MUST satisfy `S < L`, where `L = 2^252 + 27742317777372353535851937790883648493`.
4. The ordinary Ed25519 verification of RFC 8032 on the message succeeds.

A signature that is not exactly 3373 bytes is `malformed` (decided while parsing the JWS, section 5.3), not `bad_signature`.

### 4.2 JWK and thumbprint

A public key appears in documents as a JWK `{ "kty": "AKP", "alg": "mldsa65-ed25519", "pub": "<2646 characters>" }`. A JWK with a member `priv`, `d` or `seed` is `malformed`. Another `kty`, another `alg`, or a `pub` that is not a CompositePublicKey is `malformed`. Members other than `kty`, `alg`, `pub` are ignored.

The thumbprint of a key is `base64url(SHA-256(T))` (43 characters) where `T` is the UTF-8 text `{"alg":"mldsa65-ed25519","kty":"AKP","pub":"<pub>"}` with members in that order and no whitespace (RFC 7638).

### 4.3 Public key strings

A root is configured as a string `mk_pub_<mode>_<pub>` where `<mode>` is `test`, `live` or `dev` and `<pub>` is the `pub` of the JWK (2646 characters, canonical, 1984 bytes). The string has 2658 characters for `test` and `live` and 2657 for `dev`, it is a single line without spaces, and it is case sensitive. The `kid` of a root is the thumbprint of its key. A string with another prefix, mode, length (an old 43-character key included) or alphabet, or whose Ed25519 half fails checks 1 and 2 of section 4.1, is `invalid_config` at configuration time.

## 5. The JWS envelope

### 5.1 Structure

Every signed document is a compact JWS (RFC 7515): `base64url(header) "." base64url(payload) "." base64url(signature)`, signed with `mldsa65-ed25519` in the domain `jws:v1` (section 4.1) over the ASCII bytes of `base64url(header) "." base64url(payload)`. The signature is 3373 bytes, 4498 characters.

### 5.2 Header

The header is a JSON object with exactly three members: `alg`, `typ` and `kid`, in any order.

- `alg` MUST be the string `mldsa65-ed25519`.
- `typ` MUST be the string required at that position (section 5.4), compared byte for byte, in lowercase, without an `application/` prefix.
- `kid` MUST be an Id. In certificates, leaves and revocation lists it MUST equal `iss` of the payload. In requests (section 9) it MUST equal the thumbprint of the `jwk` in the payload, and the payload has no `iss`.

Any other member (`crit`, `jwk`, `jku`, `x5c`, `x5u`, `b64` and any unknown one) is rejected.

### 5.3 Parsing algorithm and error order

To parse a token against an expected `typ`, a verifier performs these steps in this order and reports the first failure:

1. If the token is longer than 98304 bytes: `too_large`.
2. Split on `.`. If the result does not have exactly 3 parts: `malformed`.
3. base64url-decode the first part (`malformed`) and parse it as JSON with section 3.4 (`malformed`). It must be an object.
4. If the header has a member `crit`: `crit_present`.
5. If the header has a member `alg` and its value is not the string `mldsa65-ed25519`: `unsupported_alg`. (`EdDSA`, `none` and `HS256` are `unsupported_alg`.)
6. If the header has a member `typ` that is a string different from the expected `typ`: `typ_mismatch`.
7. If the header does not have exactly three members, or `alg` is not `mldsa65-ed25519`, or `typ` is not the expected string, or `kid` is not an Id: `malformed`. (A header with a duplicated member was already `malformed` at step 3.)
8. base64url-decode and parse the payload (`malformed`). It must be an object.
9. base64url-decode the signature. If it is not exactly 3373 bytes: `malformed`.

The signature is not checked by parsing. Checking it is a separate step of each procedure and reports `bad_signature`.

### 5.4 `typ` values

| `typ` | Signed by | Section |
|---|---|---|
| `issuer+jwt` | root | 6.2 |
| `license+jwt` | issuer | 6.3 |
| `revocation+jwt` | root | 6.4 |
| `artifact-manifest+jwt` | issuer | 6.5 |
| `brand+jwt` | issuer | 6.6 |
| `emission-report+jwt` | issuer | 6.6 |
| `issuer-request+jwt` | new issuer key | 9.3 |
| `activation-request+jwt` | instance | 9.3 |
| `refresh-request+jwt` | instance | 9.3 |
| `deactivation-request+jwt` | instance | 9.3 |
| `trial-request+jwt` | instance | 9.3 |
| `trial-claim+jwt` | instance | 9.3 |

## 6. Documents

All documents are JSON objects. Members not defined here are ignored by verifiers, so that new optional claims do not break old verifiers. Required claims that are missing are `malformed`.

### 6.1 Date claims

`iat`, `nbf`, `exp` are NumericDate. A document that has all three MUST satisfy `iat <= exp` and `nbf <= exp`, otherwise `malformed`. The verifier clock tolerance is 300 seconds and applies only to `nbf` (section 8.5). An `iat` later than `now + 300` is not an error; it produces the warning `clock_skew`.

### 6.2 Issuer certificate (`issuer+jwt`)

| Claim | Required | Type | Rule |
|---|---|---|---|
| `iss` | yes | Thumbprint | MUST equal the `kid` of the root that signed it (and the header `kid`). |
| `sub` | yes | IssuerId | Id of the issuer. It is the `kid` and `iss` of the leaves this issuer signs. |
| `aud` | yes | Id | Product. MUST equal the configured product. |
| `mod` | yes | Mode | MUST equal the mode of the root that signed it. |
| `cnf` | yes | object | `cnf.jwk` is the issuer public key, a JWK. |
| `iat`, `nbf`, `exp` | yes | NumericDate | Section 6.1. |
| `grace` | yes | Duration | Grace period of the certificate. |
| `cap` | yes | list of Feature | No repeated entries, at most 16. Unknown capabilities are ignored. Defined capabilities: `license.issue`, `brand.sign`, `report.sign`, `artifact.sign`. |
| `features` | yes | Ceiling features | Feature ceiling. `["*"]` allows any feature. |
| `limits` | yes | map LimitKey to LimitValue | Ceiling per limit key, at most 64 keys. |
| `mdl` | yes | Duration | Maximum lifetime (`exp - iat`) of a leaf. |
| `mac` | yes | Counter | Maximum activations per license. A verifier cannot check it; a server applies it. |
| `name` | no | string | At most 200 bytes UTF-8. Informative. |

Every list in this specification (`cap`, `features`, `want.cap`, `want.features`, `revoked`, `files`, `recentReqs`) is checked in this order: it is a JSON array (`malformed`); its length is at most the maximum (`too_large`); each element is read, in order, with its grammar (`malformed`, or `too_large` for an over-long string); for `cap`, `features`, `want.cap`, `want.features` and `files` only, there are no repeated elements, compared byte for byte (`malformed`; `revoked` and `recentReqs` may repeat an element); and, for ceiling features, `*` appears only as the single element (`malformed`). The first failing check decides. `want.features` has the same maximum as `features`: 256 entries.

Every map in this specification (`limits`, `want.limits`, `labels`, `usage`) is checked in passes over all its members, so that the result never depends on the order of the members: it is a JSON object (`malformed`); its number of members is at most the maximum (`too_large`); every name matches the LimitKey grammar and every value has the type and grammar of its map, without looking at byte limits (`malformed`); every name is at most 128 bytes and every value is within its byte limit (`too_large`). The first failing pass decides. So `{"a": <65 printable bytes>, "0": "x"}` as `labels` is `malformed` in that order and in the reverse one.

### 6.3 License (`license+jwt`)

| Claim | Required | Type | Rule |
|---|---|---|---|
| `iss` | yes | Id | MUST equal the header `kid` and the certificate `sub`; otherwise `malformed`. |
| `aud` | yes | Id | MUST equal the certificate `aud` and the configured product; otherwise `wrong_audience`. A JSON array is `malformed`. |
| `sub` | yes | Id | License id. |
| `jti` | yes | Id | Document id. |
| `mod` | yes | Mode | MUST equal the certificate `mod`; otherwise `mode_mismatch`. |
| `cnf` | yes | object | `cnf.jkt` is a Thumbprint: the instance key. |
| `iat`, `nbf`, `exp` | yes | NumericDate | Section 6.1. |
| `grace` | yes | Duration | May be 0. |
| `cte` | no | NumericDate | End of the contract. |
| `plan` | yes | Id | Informative. |
| `cus` | yes | Id | Customer id. |
| `cus_name` | no | string | At most 200 bytes UTF-8. |
| `features` | yes | list of Feature | No repeats, at most 256. `*` is not a Feature: `["*"]` in a leaf is `malformed`. |
| `limits` | yes | map LimitKey to LimitValue | At most 64 keys. A missing key means unlimited. |
| `term` | no | object | See below. |
| `src` | yes | string | A SourceUrl, plus the rule of section 3.5. Otherwise `invalid_src`. |
| `meta` | no | object | At most 4096 raw bytes and depth 2. Otherwise `too_large`. |
| `msv` | no | Counter, at least 1 | Allowed only when `meta` is present; otherwise `malformed`. 0 is `malformed`. |
| `req` | no | Thumbprint | Fingerprint of the request of this instance this document answers: the request token sent offline, to `activate`, to `activation-links/redeem` or to `trial/claim`, or the `MK-SIG1` canon of a signed refresh (section 9.7). |

`term`: a JSON object. `kind` MUST be a string and, if `interval` is present, it MUST be a string; otherwise `malformed`. The value is interpreted as `{kind: "subscription", interval}` only when `kind` is `subscription` and `interval` matches `^P[1-9][0-9]{0,3}[DMY]$`; as `{kind: "perpetual"}` or `{kind: "trial"}` for those kinds; and in every other case (including absent `term`, an unknown `kind` or an invalid `interval`) as `{kind: "fixed"}`. The interpretation never changes the verification result.

`meta` depth: `meta` itself has depth 1; each nested object adds 1; an array counts as 0 more but an array that contains an object or an array makes the depth infinite. Scalars have depth 0. A depth greater than 2 is `too_large`. So `{"a":{"b":1}}` and `{"a":{"b":[1,2]}}` are accepted, `{"a":{"b":{"c":1}}}` and `{"a":[{}]}` are not.

Ceiling rules (checked against the certificate, section 8.2 step 4f and 4g):

- every `features` entry MUST be in the certificate `features`, unless that list is `["*"]`;
- for every key `k` in the certificate `limits`, the license `limits` MUST contain `k` and its value MUST be at most the certificate value (a ceiling on a key makes the key mandatory in the leaf). Keys of the license that the certificate does not bound are unconstrained;
- `cte`, when present, MUST satisfy `exp <= cte`;
- `exp - iat <= mdl` of the certificate;
- `exp <= exp` of the certificate;
- when `mod` is `dev`, `exp - iat <= 2592000` (30 days).

Violating any of them is `issuer_ceiling_exceeded`.

### 6.4 Revocation list (`revocation+jwt`)

| Claim | Required | Type | Rule |
|---|---|---|---|
| `iss` | yes | Thumbprint | MUST equal the `kid` of the signing root. |
| `aud` | yes | Id | MUST equal the configured product. |
| `mod` | yes | Mode | MUST equal the mode of the signing root. |
| `iat` | yes | NumericDate | |
| `seq` | yes | Counter | Monotonic sequence of the root's lists. |
| `revoked` | yes | list | At most 500 entries (`too_large`). Each entry is an object `{ "kid": <IssuerId of at most 40 bytes>, "at": NumericDate }`. `at` is informative. |

The list is signed by the root only; the dev root MUST NOT be used to verify a revocation list. A list is valid as a whole or ignored as a whole: any defect (signature, product, mode, size, one bad entry) makes the whole list ignored (section 8.3). Repeated `kid` values in `revoked` are not an error.

### 6.5 Artifact manifest (`artifact-manifest+jwt`)

A leaf signed by an issuer whose certificate has the capability `artifact.sign`. It states what a vendor published; it grants nothing.

| Claim | Required | Type | Rule |
|---|---|---|---|
| `iss`, `aud`, `mod` | yes | | As in a license (section 6.3). |
| `sub` | yes | ReleaseId | The release id. A value that is an Id but not a ReleaseId is `malformed`. |
| `name` | yes | Slug | Artifact name inside the product. |
| `channel` | yes | Slug | Release channel. |
| `version` | yes | Printable | 1 to 64 bytes. An empty string is `malformed`; over 64 bytes is `too_large`; a non-printable byte is `malformed`. |
| `pub` | yes | NumericDate | When the release was published. Re-signing a release keeps its `pub`. |
| `iat`, `exp` | yes | NumericDate | |
| `nbf` | no | NumericDate | Absent means `nbf = iat`. |
| `files` | yes | list | At most 256 (`too_large`), possibly empty. Each entry is an object with `path`, `size`, `sha256`; other members of an entry are ignored. |

A file entry: `size` is a Counter; `sha256` is Sha256Hex; `path` is an install path: it matches `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`, is at most 1024 bytes, has no segment equal to `.` or `..`, no segment ending in `.`, and no segment (with or without an extension) equal, ignoring case, to `CON`, `PRN`, `AUX`, `NUL`, `COM1` to `COM9`, `LPT1` to `LPT9` (a segment matches if it equals the name or the name followed by `.` and anything). So `..\x`, `C:` and `a/../b` are `malformed`. Two paths that are equal ignoring ASCII case are `malformed`.

A manifest has no grace: a `grace` claim is ignored and the grace is 0. The same ceilings as a license apply for `iat`, `exp`, `mdl`, certificate `exp` and the 30-day rule of `dev`; there are no feature or limit ceilings and no `cte`.

### 6.6 Brand and emission report

`brand+jwt` and `emission-report+jwt` are leaves that travel in a bundle and are signed by an issuer whose certificate has the capability `brand.sign` and `report.sign` respectively. Their envelope is the one of section 5 and their claims are:

| `typ` | Claims |
|---|---|
| `brand+jwt` | `iss`, `aud`, `mod`, `sub` (Id), `ver` (Counter, at least 1), `iat`, `nbf`, `exp`, `brand` (object), `assets` (list of objects `{kind: Id, path: relative path, sha256: Sha256Hex}`) |
| `emission-report+jwt` | `iss`, `aud`, `mod`, `sub` (Id), `iat`, `period` (string matching `^[0-9]{4}-(0[1-9]|1[0-2])$`), `data` (object) |

The content of `brand` and `data` is defined by the product that uses them and is outside this specification.

**Brand.** A `brand+jwt` bundle is verified with the procedure of section 8.2 through its own entry point (`verifyBrandBundle` in the TypeScript verifier, `VerifyBrandBundle` in the Go one), with `brand+jwt` as the leaf expected at position 2 and these differences:

- The inputs are `bundle`, `product`, `roots`, `devRoot`, `revokedIssuers`, `now` and the stored revocation lists (the `revocations` member of section 8.7). There is no other stored state, no `instance` and no `installed` or `fromFile`: both are false, and section 8.4 never applies.
- The certificate MUST have the capability `brand.sign` (step 2.10).
- The claims of the leaf are read in this order (step 3.5): `sub` (Id); `ver` (Counter, `0` is `malformed`); `assets` MUST be a list (`malformed`); `iat`, `nbf` and `exp`, all three required, with `iat <= exp` and `nbf <= exp`; each entry of `assets`, an object whose `path` is a relative path: it matches `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$` and has no segment equal to `.` or `..` (the other rules of the install path of section 6.5, on reserved names, segments ending in `.` and 1024 bytes, do not apply), whose `sha256` is Sha256Hex (lowercase) and whose `kind` is an Id; two paths that are equal ignoring ASCII case are `malformed`; then `brand` MUST be an object. Every shape error is `malformed`, except an Id (`sub` or the `kind` of an asset) over 128 bytes, which is `too_large` (section 3.1).
- Steps 3.6 and 3.8 to 3.11 do not apply. Step 3.7 applies as for a manifest.
- A brand has no grace, as a manifest (section 6.5): the status of section 8.5 is computed with a grace of 0, and a brand that is not valid is `expired` with the reason of section 8.5.

The verifier does not read the asset files. Comparing them with `assets` is the job of the caller: the reference SDKs fail with `artifact_integrity_failed` when the files they were given are not exactly the paths of `assets`, or when the SHA-256 of a file differs from its `sha256`. The brand test vectors are described in section 13.7.

**Emission report.** The verification of `emission-report+jwt` is not part of this version: there is no public procedure and no test vector for it, and a verifier that does not support it rejects it with `invalid_config`. A verifier that supports it applies the leaf procedure of section 8.2 with the capability `report.sign`.

## 7. Bundle (`mkb1`)

```text
mkb1~<issuer+jwt>~<leaf>[~<revocation+jwt>]
```

A bundle carries exactly one certificate, one leaf and at most one revocation list, in that order. A verifier decodes a bundle with these steps, in order:

1. Trim spaces (0x20), tabs, carriage returns and line feeds from both ends. Nothing else is trimmed.
2. If the trimmed text is longer than 294928 bytes: `too_large`.
3. Let the prefix be the text before the first `~`, or the whole text if there is none. If the prefix is empty: `malformed`. If the prefix is not exactly `mkb1` (the comparison is case sensitive: `MKB1` and `mkb9` fail): `unsupported_version`.
4. If the text contains a character outside `[A-Za-z0-9._~-]` (this includes any whitespace in the middle): `malformed`.
5. Split on `~` and drop the prefix. If there are fewer than 2 or more than 3 parts, or any part is empty (this includes a trailing `~`): `malformed`.
6. Parse the first part with section 5.3 and `typ` `issuer+jwt`; then the second with the `typ` of the leaf that the caller asked to verify (`license+jwt` or `artifact-manifest+jwt` in the test vectors); then, if present, the third with `revocation+jwt`. Any failure of the first two is reported. For the third part only `typ_mismatch` is reported; any other failure of the third part is ignored here and is handled as `revocation_ignored` in section 8.3.

A certificate placed in the leaf position, or a leaf in the first position, is `typ_mismatch`. The certificate of a reseller is signed directly by the product root, with its own ceilings; there are no intermediate certificates in `mkb1`.

## 8. Verification

### 8.1 Inputs and configuration

A verifier is called with:

| Input | Meaning |
|---|---|
| `bundle` | The text to verify. |
| `leafTyp` | `license+jwt` or `artifact-manifest+jwt`: the leaf expected at position 2. |
| `product` | An Id: the product the caller serves. |
| `roots` | List of 1 to 8 root strings (section 4.3), all of the same mode, which is `test` or `live`. |
| `devRoot` | Optional root string with mode `dev`. Honored only by a development build (section 11.2). |
| `instance` | Optional Thumbprint: the key of this instance. Required for a license when `installed` or `fromFile` is true. |
| `revokedIssuers` | Optional list of IssuerId: a static revocation list. |
| `now` | NumericDate. |
| `state` | Optional stored state (section 8.7). |
| `installed` | Optional boolean, default false (section 8.6). |
| `fromFile` | Optional boolean, default false (section 8.6). |

Before looking at the bundle, a verifier validates the configuration. Any of these is `invalid_config`, and takes precedence over every document error:

- `product` is not an Id;
- `roots` is empty, has more than 8 entries, has an entry that is not a valid root string (section 4.3), has entries of different modes, or has an entry of mode `dev`;
- `instance` is present and not a Thumbprint;
- `devRoot` is honored and is not a valid root string of mode `dev`, or its thumbprint equals the thumbprint of any entry of `roots`;
- `revokedIssuers` is not a list of IssuerId;
- `now` is not a Counter;
- `state` is present and not valid (section 8.7);
- `installed` or `fromFile` is not a boolean;
- `leafTyp` is `license+jwt`, `installed` or `fromFile` is true, and `instance` is absent (a re-read of a stored license and a file installation always concern the license of this instance);
- `leafTyp` is not `license+jwt` or `artifact-manifest+jwt`.

If `devRoot` is given and this build does not honor it, the verifier ignores it completely (it is not validated) and adds the warning `dev_root_ignored`. The root list used below is `roots` plus the dev root when honored. The mode of the configuration is the mode of `roots`.

### 8.2 Procedure for a bundle

The steps are in the order in which errors are reported: the first failing check decides the result. A "warning" never stops the procedure. A check written as "MUST be an X and equal Y" reports the shape error of X first (`malformed`, or `too_large` for a string over its byte limit) and then the mismatch error named for it.

1. Validate the configuration (section 8.1) and decode the bundle (section 7, steps 1 to 6).

2. **Certificate.** Let `H` be the header of the first part.
   1. Find the root whose `kid` equals `H.kid`. If there is none: let `m` be the `mod` member of the (unverified) payload. If `m` is `test` or `live` and differs from the mode of the configuration, the error is `mode_mismatch`; in every other case (including `m` equal to `dev`, absent or invalid) it is `unknown_root`. The unverified value is used only to choose the error and never to accept anything.
   2. Check the signature of the certificate with that root key (section 4.1): `bad_signature`.
   3. `iss` MUST be a Thumbprint equal to the root `kid`; otherwise `malformed`.
   4. `aud` MUST be an Id and equal `product`; otherwise `wrong_audience`.
   5. `mod` MUST be a Mode and equal the mode of that root; otherwise `mode_mismatch`.
   6. `sub` MUST be an IssuerId.
   7. `cnf.jwk` MUST be a JWK (a key that is a small-order point is not rejected here; it fails at the leaf signature).
   8. `iat`, `nbf`, `exp` (and the inequalities of section 6.1), then `grace`, `mdl`, `mac` MUST be valid.
   9. `cap` (list of Feature, no repeats, at most 16), then `name` if present.
   10. `cap` MUST contain the capability the leaf needs (`license.issue` for a license, `artifact.sign` for a manifest, `brand.sign`, `report.sign`); otherwise `issuer_capability_missing`.
   11. `features` (ceiling features), then `limits` MUST be valid.
   12. If `installed` is false and `now < nbf - 300`: `not_yet_valid`.
   13. If `iat > now + 300`: add the warning `clock_skew`.

3. **Leaf.**
   1. Check the signature of the leaf with the certificate key: `bad_signature`.
   2. `iss` MUST be an Id, equal to the header `kid` and to the certificate `sub`; otherwise `malformed`.
   3. `aud` MUST be an Id and equal the certificate `aud` (which already equals `product`); otherwise `wrong_audience`.
   4. `mod` MUST be a Mode and equal the certificate `mod`; otherwise `mode_mismatch`.
   5. The claims of the leaf are read in this order (shape errors are `malformed` or `too_large` as stated in sections 6.3 and 6.5). For a license the order is: `sub`, `jti`, `cnf.jkt`, `iat`, `nbf`, `exp` and their inequalities, `grace`, `plan`, `cus`, `features`, `limits`, `src` (must be a string), `term`, `cte`, `cus_name`, `meta` (must be an object), `msv`, `req`; and `msv` without `meta` is `malformed`. For a manifest the order is: `sub` (Id), `iat`, `exp`, `nbf`, then the ReleaseId rule and the inequalities, then `name`, `version`, `channel`, `pub`, `files`.
   6. License only: ceilings on `features`, then on `limits`, then `exp <= cte`: `issuer_ceiling_exceeded`.
   7. Lifetime and certificate ceilings: `exp - iat <= mdl`, `exp <= certificate exp`, and the 30-day rule for `dev`: `issuer_ceiling_exceeded`. Then, if `installed` is false and `now < nbf - 300`: `not_yet_valid`. Then, if `iat > now + 300`: add the warning `clock_skew`.
   8. License only: if `instance` is configured and `cnf.jkt` differs from it: `instance_mismatch`.
   9. License only: if `fromFile` is true, the license has `req` and `req` is not an element of `state.recentReqs`: `instance_mismatch` with the cause `request_mismatch`.
   10. License only: `src` is a valid `src` (sections 3.5): `invalid_src`.
   11. License only: `meta` size and depth (section 6.3): `too_large`.

4. **Revocation.** Compute the revoked set with section 8.3.

5. **Staleness.** If `installed` is false and the certificate `sub` is not in the revoked set, apply section 8.4: `stale_document`.

6. **State.** Compute the status with section 8.5.

7. **Output.** Return the status, the entitlements (section 8.5), the warnings and the new state (section 8.7).

### 8.3 Revocation lists

The inputs are the stored lists (`state.revocations`, a map from root `kid` to `{ seq, token }`), the third part of the bundle if any, and the static list `revokedIssuers`.

Verifying one list `token` against the configured product and the configured `roots` only (the dev root is never used):

1. Parse it with `revocation+jwt` (section 5.3).
2. Find the root with `kid` equal to the header `kid`: `unknown_root`.
3. Check the signature: `bad_signature`.
4. `iss` MUST be a Thumbprint equal to the root `kid`: `malformed`.
5. `aud` MUST be an Id equal to `product`: `wrong_audience`.
6. `mod` MUST equal the mode of the root: `mode_mismatch`.
7. `iat` and `seq` MUST be Counters; `revoked` MUST be a list of at most 500 entries, each as in section 6.4.

Any failure means the list is "invalid". Processing:

1. For every stored entry, look at its key. If the key is not the `kid` of a root in `roots` or of the honored dev root, drop the entry silently, with no warning. Otherwise verify its `token` as above, against `roots` only (the dev root verifies nothing). If it is invalid, or the `iss` of the list differs from the stored key, add the warning `revocation_ignored` and drop it; otherwise keep it. Consequently an entry stored under the key of the honored dev root is always invalid (`unknown_root`) and is dropped with the warning, while under a build that ignores the dev root it is dropped silently.
2. If the bundle has a third part: verify it. If it is invalid, add the warning `revocation_ignored` and ignore it. If it is valid and its `seq` is strictly greater than the `seq` of the kept list of the same root (or there is none), it replaces that list. A `seq` equal to or lower than the kept one leaves the kept list in place.
3. The revoked set is the union of `revokedIssuers` and the `kid` of every entry of every kept list whose `mod` equals the `mod` of the leaf being verified.

The lists to store are the kept lists, each as `{ seq, token }` with the `seq` from the signed list (never the stored number) and the exact token text.

The verifier MUST NOT fetch lists. A server or SDK delivers them.

### 8.4 Staleness

When the certificate `sub` is not revoked and `installed` is false:

- For a license: if `state.maxIatBySub` has an entry for the license `sub` and the license `iat` is lower than it: `stale_document`. An equal `iat` is accepted.
- For a manifest: let `key = channel + "/" + name`. If `state.maxPubByChannelName` has an entry for `key` and the manifest `pub` is lower: `stale_document`. Then, if `state.maxIatBySub` has an entry for the manifest `sub` and the manifest `iat` is lower: `stale_document`.

### 8.5 Status, clock and entitlements

Let `cert` be the certificate and `doc` the leaf (a manifest has `grace = 0`). Let:

```text
issuerGraceUntil = cert.exp + cert.grace
graceUntil       = min(doc.exp + doc.grace, issuerGraceUntil)
```

The status is the first of these rules that applies:

| Order | Condition | Result |
|---|---|---|
| 1 | The certificate `sub` is in the revoked set | `expired`, reason `issuer_revoked` |
| 2 | `max(state.maxIat, state.maxSeenNow, doc.iat) > now + 86400 + 300` | `expired`, reason `clock_rollback` |
| 3 | `now >= issuerGraceUntil` | `expired`, reason `issuer_expired` |
| 4 | `now < doc.exp` | `valid` |
| 5 | `now < graceUntil` | `grace` |
| 6 | otherwise | `expired`, reason `document_expired` |

Notes:

- The tolerance of 300 seconds for `nbf` and `iat` is fixed. Rule 4 does not look at `nbf`: an `nbf` in the future was already reported as `not_yet_valid` in step 8.2 unless `installed` is true.
- The rollback test of rule 2 is exact: a clock mark of `now + 86400 + 300` is not a rollback, one second more is. `state.maxIat` and `state.maxSeenNow` are 0 when absent. The `iat` of the document being verified counts even though it is not stored yet. There is no sticky state: the result is recomputed on every call.
- `state.maxSeenNow` is the clock high-water mark: the highest `now` at which a stateful verifier verified an authentic bundle (section 8.7). With it, a clock moved back more than a day below a time the verifier already saw is `clock_rollback` even when no signed `iat` is ahead of `now` (a clock set back after the document was read). The mark bounds how far a clock can go back; it cannot detect a clock that stops and never goes back below the mark. Offline, such a clock is undetectable by any verifier: the bound is the next contact with the server, whose signed `iat` raises `maxIat`. The tolerance is the same one day plus 300 seconds as for `maxIat`, so a clock corrected by up to a day (time zone or manual errors) never fails. A clock that jumped forward and was corrected recovers in two ways: the mark never rises above the `graceUntil` of the document being verified (section 8.7), and a license bound to a request of this instance lowers the mark to its `iat` (below).
- **Bound license.** When `installed` is false and the license `req` is an element of `state.recentReqs`, the verifier first evaluates the rules with a state whose `maxSeenNow` is the license `iat` and whose `recentReqs` no longer contains `req`. If that status is not `expired`, it is the status, and that state is the one section 8.7 updates: the request is consumed and the mark drops to the signed `iat`. Otherwise the license is evaluated with the state as given and nothing is consumed. A license without `req`, or with a `req` already consumed (an earlier answer replayed by whoever controls the network), never lowers the mark.
- A manifest at exactly `now = exp` is `expired` with `document_expired`, because its grace is 0.
- Precedence: `issuer_revoked` over `clock_rollback` over `issuer_expired` over the document states.
- `serverTime` or any other unsigned time never feeds `maxIat` nor `maxSeenNow`. Only signed `iat` values and the `now` of the verifier do.

Entitlements for a license: the `features` of the license and its `limits`, except for the reason `issuer_revoked`, where the result MUST be `features: []` and `limits: {}` (the entitlements could have been chosen by whoever stole the issuer key). All other `expired` reasons keep the entitlements, so that the product can disable what is gated and keep working for what already exists. The result also carries the license `plan`, `sub`, `exp` and `graceUntil`. A manifest result carries its `sub`, `exp` and `graceUntil` and no entitlements.

### 8.6 `installed` and `fromFile`

`installed: true` is used to re-read a document that was already accepted and stored. It skips the `not_yet_valid` checks (steps 2.12 and 3.7) and the staleness check (step 5). This lets a clock that goes back a few minutes after a refresh not invalidate the stored document; larger rollbacks are covered by rule 2 of section 8.5. Because the stored state is not authenticated, a caller that re-reads its stored bundle with `installed: true` SHOULD still reject it as `stale_document` when the issuer is not revoked and the license `iat` is lower than `state.maxIatBySub[sub]` of the state it passed (an older document swapped into the storage); the reference SDK does.

`fromFile: true` is used when the bundle was installed from a file that answers an offline request. It enables step 3.9. When the license has no `req` the step has no effect.

### 8.7 Stored state and its update

The state is a JSON object:

```json
{
  "maxIat": 0,
  "maxSeenNow": 0,
  "revocations": { "<root kid>": { "seq": 4, "token": "<revocation+jwt>" } },
  "maxIatBySub": { "<leaf sub>": 1792310400 },
  "maxPubByChannelName": { "<channel>/<name>": 1792306800 },
  "recentReqs": ["<fingerprint of an offline request>"]
}
```

A state is valid if: `maxIat` is a Counter (required); `maxSeenNow` (default 0) is a Counter; `maxIatBySub` is an object from Id to Counter (required); `maxPubByChannelName` (default `{}`) is an object whose keys are two Slugs joined by `/` and whose values are Counters; `recentReqs` (default `[]`) is a list of at most 8 Thumbprints; and `revocations` (default `{}`) is an object whose keys are Thumbprints and whose values are objects with a Counter `seq` and a string `token`. An invalid state is `invalid_config`.

After a bundle verification, the state to store is:

- `revocations`: the lists kept by section 8.3;
- the starting point is the state given, or the bound state of section 8.5 when the license was bound to a request;
- if the status is `expired` (any reason): `maxIat`, `maxIatBySub`, `maxPubByChannelName` and `recentReqs` are returned unchanged;
- otherwise: `maxIat = max(maxIat, doc.iat)`; `maxSeenNow = max(maxSeenNow, doc.iat)`; `maxIatBySub[doc.sub] = max(previous or 0, doc.iat)`; for a manifest also `maxPubByChannelName[channel/name] = max(previous or 0, pub)`; `recentReqs` unchanged;
- in every case, last: `maxSeenNow = max(maxSeenNow, min(now, graceUntil))`, with the `graceUntil` of section 8.5. The returned state always carries `maxSeenNow`; a stored state written before this member existed is valid and has no mark.

Only `maxIat` and `maxIatBySub` are required in a state; the others take their defaults when absent, and a caller with no stored state passes `{ "maxIat": 0, "maxIatBySub": {} }`. A verifier does not persist anything. The caller stores the returned state, replacing the previous one. A verifier that handles both licenses and manifests keeps one state for both, and each kind preserves the fields that are not its own.

## 9. Requests

### 9.1 General rules

Requests are signed by the key they carry in the payload claim `jwk` (proof of possession). They are tolerant of unknown claims and strict about the types and limits of the known ones.

Common claims, required in every request type below:

| Claim | Type |
|---|---|
| `jwk` | JWK |
| `aud` | Id: the product |
| `nonce` | Nonce |
| `iat` | NumericDate |

### 9.2 Verification of a request

Inputs: `token`, the expected `typ`, `product`, `now`, and as applicable `channel` (`network` or `file`; any other value is `invalid_config`), `mod`, `seenHashes` (a list of Thumbprint strings) and `activation` (`{ epoch, lastIat }`, both Counters; otherwise `invalid_config`). The steps, in order:

1. `now` MUST be a Counter (`invalid_config`).
2. Parse the token with section 5.3 and the expected `typ`.
3. `jwk` MUST be a JWK (`malformed`). Let `jkt` be its thumbprint. The header `kid` MUST equal `jkt`; otherwise `malformed`.
4. Check the signature with the `jwk` key (section 4.1): `bad_signature`. A `jwk` that is a small-order point fails here.
5. Read the claims of the request type (section 9.3): `malformed` or `too_large`.
6. `aud` MUST equal `product`: `wrong_audience`.
7. If the request type has `mod` and a `mod` is given: it MUST be equal: `mode_mismatch`.
8. Lifetime: if `iat > now + 300` or `now >= iat + L`, where `L` depends on the type (section 9.3): `expired_request`.
9. Replay: let `fingerprint = base64url(SHA-256(token))` over the ASCII bytes of the whole compact token. If `seenHashes` contains it: `replayed_request`. (`trial-request+jwt` is not checked: it is idempotent by `nonce`.)
10. Epoch (only `activation-request+jwt` and `refresh-request+jwt`, and only if `activation` is given): if `takeover` is true, then `epoch > activation.epoch` and `iat > activation.lastIat` are both required; if `takeover` is false, `epoch` MUST equal `activation.epoch`. Otherwise `epoch_conflict`.

Configuration and input errors of the request, canon and revocation kinds, all reported as the error code shown:

| Input | Code |
|---|---|
| `now` not a Counter (also the canon `timestamp`, which is used as `now`) | `invalid_config` |
| `channel` not `network` or `file` for a type that uses it | `invalid_config` (checked before the token is read) |
| `activation` given but `epoch` or `lastIat` not a Counter | `invalid_config` (checked after the replay step) |
| `product` is not an Id (any kind, checked before the token is read) | `invalid_config` |
| `product` is an Id different from the token `aud` | `wrong_audience` |
| `mod` expected but different from the token (or not a Mode) | `mode_mismatch` |
| `seenHashes` present but not a list of at most 10000 Thumbprint-shaped fingerprints (not checked for `trial-request+jwt`, which ignores it) | `invalid_config` (checked before the token is read) |
| `typ` that is not one of the six request types the verifier supports | `invalid_config` |
| Revocation kind: `token` not a string, `mod` not a Mode, `state` present and neither `null` nor an object, `state.revocations` invalid, `product` or `roots` invalid | `invalid_config` |

### 9.3 Request types

| `typ` | Extra claims | Lifetime `L` |
|---|---|---|
| `activation-request+jwt` | `mod` (Mode, required); exactly one of `lkh`, `alc` (Thumbprint, see below); `epoch` (Counter, required); `takeover` (boolean, optional, default false); `hostname` (Printable, at most 253 bytes, optional); `version` (Printable, at most 64 bytes, optional); `labels` (optional); `usage` (optional) | 600 s if `channel` is `network`; 604800 s if `file` |
| `refresh-request+jwt` | `sub` (Id, required); `epoch` (required); `takeover`, `version`, `labels`, `usage` (all optional) | as above |
| `deactivation-request+jwt` | `sub` (Id, required); `epoch` (required) | as above |
| `trial-request+jwt` | `epoch` (required); `returnUrl` (SourceUrl, required); `email` (optional); `version` (Printable, at most 64 bytes, optional) | 3600 s |
| `trial-claim+jwt` | none | 600 s |
| `issuer-request+jwt` | `mod` (Mode, required); `sub` (IssuerId, optional); `name` (at most 200 bytes, optional); `want` (object, required, see below) | 604800 s |

The common claims of section 9.1 are required in every type. Exactly one of `lkh` and `alc` is required in an activation request; both, or neither, is `malformed`. `takeover` that is not a JSON boolean is `malformed`.

- `labels`: an object with at most 8 members (`too_large`); each key a LimitKey; each value a Printable string of at most 64 bytes (more is `too_large`, a non-printable character is `malformed`). The passes of section 6.2 decide between the two.
- `usage`: an object with at most 32 members; each key a LimitKey; each value a Counter.
- `email`: a string (a longer one is `too_large`, a non-string is `malformed`) of at most 254 bytes matching `^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$`; if it does not match, `malformed`.
- `returnUrl`: a SourceUrl; otherwise `malformed`.
- `want` of an issuer request: `cap` (list of at most 16, no repeats, each one of the four capabilities of section 6.2, anything else `malformed`), `features` (ceiling features, at most 256), `limits` (map of LimitKey to LimitValue, at most 64), `mdl` (Duration), `mac` (Counter). `want` is a request, not a grant: a signer may sign a certificate with lower ceilings, and the certificate is always the document of section 6.2, never the request.
- `mod` of `activation-request+jwt` and `issuer-request+jwt` is checked in step 7 against the mode of the signer. For the other types no mode is checked.
- The `epoch` rules of step 10 do not apply to `deactivation-request+jwt`, `trial-request+jwt`, `trial-claim+jwt` or `issuer-request+jwt`.

### 9.4 Credential hashes

`lkh` is `base64url(SHA-256(K))` where `K` is the UTF-8 text of the complete license key (with its prefix) from which every space, tab, carriage return and line feed has been removed. An empty `K` is invalid.

`alc` is `base64url(SHA-256(C))` where `C` is the activation code from which every space, tab, carriage return, line feed and `-` has been removed, and in which only the ASCII letters `a` to `z` are changed to uppercase (no Unicode case rules). An empty `C` is invalid.

`lkh` is a bearer secret: whoever has it can build a request with their own key. A file that contains it MUST be treated like the key itself.

### 9.5 Epoch and takeover

`epoch` is a Counter that an instance stores with its key and increases when it detects that it was restored from a backup. A `takeover: true` request asks to recover a license even if the server has the activation with another `epoch`; it is valid only with an `epoch` greater than the stored one and an `iat` greater than the `iat` of the last accepted request of that activation (step 10 of section 9.2). `takeover` is always inside the signed token and never in an unsigned body. A request without `takeover` (or with `takeover: false`) whose `epoch` differs from the stored one is also `epoch_conflict`.

### 9.6 Replay and single use

A server that accepts requests keeps the fingerprint of each accepted token for its whole maximum lifetime and rejects a repeated one with `replayed_request`; this is the `seenHashes` of section 9.2. The server side storage is not defined here.

The fingerprint of a request is also what a license can carry in `req`: the SHA-256 of the token in base64url, or, for a signed instance request, the SHA-256 of the bytes of its `MK-SIG1` canon in base64url. An SDK keeps the fingerprints of the last 8 requests that can be answered with a license (offline requests, activations, redemptions, trial claims and refreshes), adding each one before it sends the request (`recentReqs`). When it installs a bundle from a file (`fromFile`), a license with `req` MUST be one of them (section 8.2 step 3.9), and `cnf.jkt` MUST be its own key. A license without `req` is accepted if `cnf.jkt` matches.

### 9.7 Signed instance requests (`MK-SIG1`)

Every call from an instance to a path `/v1/instance/*` is signed with these HTTP headers, except for the routes that are authenticated by a signed request body (`activate`, `activation-links/redeem`, `trial/claim`, `trial/requests`) or are public (`challenge`, `revocations`):

| Header | Value |
|---|---|
| `Marquekey-Instance-Key` | `jkt` of the instance (Thumbprint) |
| `Marquekey-Instance-License` | `sub` of the license (Id) |
| `Marquekey-Instance-Timestamp` | NumericDate in decimal |
| `Marquekey-Instance-Nonce` | Nonce |
| `Marquekey-Instance-Signature` | CompositeSignature of the canon (4498 characters), made in the domain `instance-request:v1` |
| `Marquekey-Instance-Epoch` | `epoch`, a Counter in decimal, without leading zeros. It is the only source of `epoch` in these requests; bodies do not carry it. |

Header names are case insensitive. Each header MUST appear exactly once. Numbers use the decimal grammar `0|[1-9][0-9]*`.

The canon, signed with the instance key, is the UTF-8 text of these nine fields joined by a single line feed (0x0A), with no line feed at the end:

```text
MK-SIG1
METHOD
target
license
jkt
epoch
timestamp
nonce
sha256hex(body)
```

- `METHOD` is the HTTP method in uppercase ASCII letters. A verifier uppercases `a-z` and then requires the method to match `^[A-Z]+$` (`malformed`).
- `target` is the part of the request URL from the first occurrence of `/v1/instance/` in its path, through the end of the query string as it was sent, without reordering or decoding. The whole URL MUST consist of characters 0x21 to 0x7E and MUST NOT contain `#`; the path MUST contain `/v1/instance/`; otherwise `malformed`. The host is not part of the canon.
- The route is the path after `/v1/instance/` without trailing slashes and without the query. If it equals `activate`, `activation-links/redeem`, `trial/claim`, `trial/requests`, `challenge` or `revocations`, the request is not signed with this scheme and a signer or verifier MUST reject it (`malformed`).
- `license` and `jkt` are the header values. `epoch` and `timestamp` are in decimal without leading zeros.
- `sha256hex(body)` is the lowercase hexadecimal SHA-256 of the exact bytes of the body. An empty body gives the hash of the empty string (`e3b0c442...b855`).

To verify, given the request, the public key as a JWK and `now`:

1. `now` MUST be a Counter (`invalid_config`). The JWK MUST be valid (`malformed`).
2. Read the six headers; a missing or duplicated header, a `jkt`, `nonce` or signature with the wrong shape (the signature MUST be a CompositeSignature), a `license` that is not an Id, or a number that is not decimal: `malformed`.
3. Canonicalize the method and compute the target (`malformed`).
4. If `|now - timestamp| > 300`: the error `clock_skew`, which carries the received timestamp so that a client can retry once with a corrected clock.
5. If `jkt` differs from the thumbprint of the JWK: `bad_signature`.
6. Check the composite signature of the canon in the domain `instance-request:v1` (section 4.1): `malformed` if it is not a CompositeSignature, `bad_signature` if it does not verify.

The six headers together are about 4.9 KB, which fits the default header limits of common HTTP servers and proxies. The server also rejects a repeated nonce for that `jkt` in the last 600 seconds with `replayed_request`; that part needs storage and is not a function of the request.

## 10. Errors and warnings

### 10.1 Document errors

| Code | When it applies |
|---|---|
| `malformed` | Invalid JSON or base64url, duplicate names, a claim with the wrong type or grammar, a missing required claim, `kid` different from `iss`, header with extra or missing members, wrong number of bundle or token parts, signature not 3373 bytes, and every other shape error not named below. |
| `too_large` | A limit of section 3.2 is exceeded: tokens, bundle, `meta`, lists, ids over 128 bytes. |
| `unsupported_version` | A bundle prefix other than `mkb1`. |
| `unsupported_alg` | Header `alg` is present and is not `mldsa65-ed25519`. |
| `crit_present` | Header has `crit`. |
| `typ_mismatch` | Header `typ` is not the one required at that position. |
| `unknown_root` | The certificate `kid` is not a configured root (section 8.2 step 2.1). |
| `bad_signature` | The composite signature fails section 4.1, or `Marquekey-Instance-Key` does not match the key. |
| `wrong_audience` | `aud` differs from the configured product, or between certificate and leaf. |
| `mode_mismatch` | `mod` differs between root, certificate and leaf, or from the expected mode of a request. |
| `issuer_capability_missing` | The certificate does not have the capability the leaf needs. |
| `issuer_ceiling_exceeded` | Feature outside the ceiling, a limit above the ceiling or absent when the ceiling bounds it, `exp - iat > mdl`, `exp` over the certificate `exp`, `exp > cte`, a `dev` document that lives over 30 days. |
| `instance_mismatch` | `cnf.jkt` differs from the configured `instance`. With the cause `request_mismatch`: the license `req` is not among the recent requests. |
| `not_yet_valid` | `now < nbf - 300` for the leaf or the certificate (unless `installed`). |
| `invalid_src` | `src` fails section 3.5. |
| `stale_document` | Section 8.4. |
| `invalid_config` | Invalid configuration or state (section 8.1). The ordinary document errors never use it. |

### 10.2 Request errors

These are used by the request and canon kinds, together with the codes of section 10.1:

| Code | When it applies |
|---|---|
| `expired_request` | The request is older than its lifetime or `iat` is more than 300 seconds in the future. |
| `replayed_request` | The fingerprint is in `seenHashes`. |
| `epoch_conflict` | Section 9.2 step 10. |
| `clock_skew` | A signed instance request whose timestamp is more than 300 seconds from `now`. |

### 10.3 Warnings

A warning does not reject anything. They are returned as a list without repeats.

| Warning | When it is added |
|---|---|
| `clock_skew` | The `iat` of the certificate or of the leaf is more than 300 seconds after `now`. |
| `dev_root_ignored` | `devRoot` was given to a build that does not accept it (section 11.2). |
| `revocation_ignored` | A revocation list (the third part of the bundle or a stored one) is invalid (section 8.3). |

### 10.4 Status

Besides the errors, a successful verification returns one of `valid`, `grace`, `expired` (section 8.5). `expired` always has a `reason`: `document_expired`, `issuer_expired`, `issuer_revoked` or `clock_rollback`.

## 11. Security requirements

### 11.1 A JWT library alone never verifies a license

A license is a JWT, so a standard JWT library can read `iat`, `nbf`, `exp`, `aud`, `iss` and `sub`. Reading is not verifying. The key that signs a license is carried inside the same bundle, in the certificate. Verifying the license with that key without verifying the certificate against a root that the verifier already trusts accepts any license that anybody fabricates with their own key.

Therefore:

- A verifier MUST verify the certificate against a configured root before it trusts the key in it, and MUST apply the whole procedure of section 8.2.
- An implementation MUST NOT accept or authorize a license on the basis of a signature check made by a generic JWT library alone, and MUST NOT take the issuer key from the bundle without checking the certificate.
- Reading a license with a JWT library for display (dates, `aud`, `sub`) after a verification by a conforming verifier is allowed.

### 11.2 Development root

A development root (`mk_pub_dev_...`, mode `dev`) lets a developer test with documents signed by a private key that stays on the developer machine. Because the product software runs on machines controlled by the customer, acceptance of a development root MUST depend on how the software was built and never on anything the customer can set at run time.

- A verifier has two builds: a default build and a development build. Only the development build honors `devRoot`. The default build ignores it and adds the warning `dev_root_ignored`; the documents are then verified with `roots` only.
- The choice of build MUST NOT be made from an environment variable, a command line flag, a file or any other input read at run time. In the reference TypeScript package it is made with the package export condition `marquekey-dev-root` (never with the generic `development` condition, which some bundlers select by default); in Go with the build tag `marquekeydev`. A different language MUST use an equivalent choice that is fixed when the artifact is built or packaged, for example a separate entry module in Python. The development build is a separate artifact or entry point; one artifact MUST NOT contain both behaviors selected by a flag, environment variable, argument or configuration. A conformance runner reaches the development build only through the separate command of section 14.
- A document with `mod: "dev"` lives at most 30 days (`issuer_ceiling_exceeded`), and a dev chain verified without a honored `devRoot` is `unknown_root`, never `mode_mismatch`.
- The dev root never signs revocation lists. A dev document can only be revoked through the static `revokedIssuers`.
- The private key of the dev root MUST NOT leave the developer machine and the public one SHOULD NOT be published in a repository or in CI.

### 11.3 No network, no ambient configuration

A verifier MUST NOT use the network, MUST NOT read environment variables that change the verification, MUST NOT accept a root that was not passed to it, and MUST NOT turn a failure to obtain data into "no license". There is no mode that skips verification.

### 11.4 Other requirements

- Algorithm downgrade: only `mldsa65-ed25519`, and both halves are always checked. A header with `alg` `EdDSA`, `none` or `HS256` is `unsupported_alg`.
- Type confusion: `typ` is checked by position; a request is never accepted as a license because its header `kid` is a thumbprint of the payload `jwk` and its `typ` is different.
- Product and mode confusion: `aud` and `mod` are in the certificate and the leaf, and roots are per product and mode.
- Parser differences: the rules of sections 3.3, 3.4 and 4.1 are normative so that every implementation gives the same answer on the same bytes.
- Clock rollback: rule 2 of section 8.5.
- Known limit: an exact copy of an instance (same key, same `epoch`) is indistinguishable from the original. `epoch` only detects restores that were reported.

## 12. Versioning

- An incompatible change (a new required claim, a rule that rejects what was accepted, a change of canon, a change of the bundle prefix) is a new `typ`, for example `license-v2+jwt`, never a media type parameter, and a new directory `vectors/v2`. A new bundle layout is a new prefix (`mkb2`).
- Claims added later are optional and unknown claims are ignored, so old verifiers keep working.
- During a transition a verifier may accept both `typ` values.
- The suite `vectors/v1` is the definition of version 1 and is frozen after publication except for errors in it.

## 13. Test vectors

### 13.1 Layout

```text
vectors/v1/
  keys.json         seeds and public keys used by the vectors
  index.json        list of every vector with its category
  valid/ grace/ expired/ errors/ requests/ revocation/ artifacts/ composite/
    <name>.json     one vector
  composite/keys.json  seeds and public key of the signature vectors
vectors/brand/
  keys.json         seeds and public keys of the brand vectors
  index.json        list of every brand vector
  <name>.json       one brand vector (section 13.7)
```

`index.json` is `{ "version": "v1", "vectors": [ entry, ... ] }`. Each entry has `id`, `category` (the directory), `kind`, `file` (path relative to `vectors/v1`), `expected` (a summary of the file) and, when they apply, `build`, `fabricated` and `recipe`. The vector file is the complete reference; the summary in `index.json` is not.

### 13.2 A vector file

```json
{
  "id": "valid/basic",
  "kind": "bundle",
  "description": "Certificate signed by the configured root and a license inside every ceiling",
  "input": { "...": "see section 13.3" },
  "expected": { "result": "valid", "...": "see section 13.4" }
}
```

Members: `id` (unique; the path without `.json`), `kind`, `description`, optional `build`, optional `fabricated` and `recipe`, `input`, `expected`.

### 13.3 Kinds and inputs

| `kind` | `input` | What the verifier does |
|---|---|---|
| `bundle` | `bundle`, `product`, `roots`, `now`, `state`, `leafTyp`, `revokedIssuers`, and optionally `instance`, `devRoot`, `installed`, `fromFile` | Section 8.2. `state` is the stored state of section 8.7 and is always present in the vectors. `leafTyp` is `license+jwt` or `artifact-manifest+jwt`; any other value is `invalid_config`. |
| `request` | `token`, `typ`, `channel` (`network` or `file`), `product`, `mod` (`test`, `live`), `now`, and optionally `seenHashes`, `activation` (`{ epoch, lastIat }`) | Section 9.2 with the verification of the type in `typ`. `mod` is the expected mode for `activation-request+jwt` and `issuer-request+jwt`; `channel` applies to `activation`, `refresh` and `deactivation`; `seenHashes` to every type but `trial-request`; `activation` to `activation` and `refresh`. |
| `canon` | `method`, `target`, `license`, `jkt`, `epoch`, `timestamp`, `nonce`, `body` (a string, UTF-8), `signature`, `jwk` | Section 9.7 with `now = timestamp`, the six headers built from the fields (`timestamp` and `epoch` as decimal text), and `target` as the request URL. |
| `composite` | `alg`, `jwk`, `domain`, `message` (base64url of the message bytes), `signature` | Section 4.1: `alg` other than `mldsa65-ed25519` is `unsupported_alg`; then the JWK is read (section 4.2) and the signature is verified in the `domain` over the message. |
| `revocation` | `token`, `roots`, `product`, `mod`, and optionally `state` (`{ revocations }`) | Section 8.3 with only that token as the bundled list, no static list. The `mod` is the mode of the leaf for which the revoked set is computed. |

Inputs that are off this table are answered, never crashed on. `now` of `bundle` and `request` and `timestamp` of `canon` are required: absent, `null`, or anything that is not a JSON number with a Counter value (a quoted number such as `"1"` included) is `invalid_config`; a verifier never falls back to its own clock. A `bundle` `state` that is absent or `null` is the empty state of section 8.7, and a revocation `state` that is absent or `null` has no stored lists. In `request` a `token` that is not a string, and in `canon` a `method`, `target` or `body` that is not a string, is read as the empty string (so `malformed`, or `bad_signature` for the body). In `composite` a `message` or `signature` that is not a string is read as the empty string.

### 13.4 Expected output (fixed keys)

The output of a verifier for a vector is a JSON object with exactly these keys, plus `id` (section 14). A key that the table lists is always present; when it does not apply it has the value `null` (as `features`, `limits` and `plan` do for a manifest), and it is never omitted.

| `kind` and outcome | Keys |
|---|---|
| any `kind`, error | `result: "error"`, `code` (a code of section 10), and `cause` only when the error has a cause (today only `"request_mismatch"` with `instance_mismatch`). Nothing else. |
| `bundle`, status `valid`, `grace` or `expired` | `result` (`valid`, `grace` or `expired`), `reason` only for `expired`, `features`, `limits`, `plan`, `sub`, `exp`, `graceUntil`, `warnings`, `state` |
| `revocation`, success | `result: "ok"`, `revoked`, `state`, `warnings` |
| `composite`, success | `result: "valid"` |
| `request`, success | `result: "ok"` |
| `canon`, success | `result: "ok"` |

For a license bundle `features`, `limits`, `plan`, `sub`, `exp` come from the license (with the `issuer_revoked` exception of section 8.5). For an artifact manifest bundle, `features`, `limits` and `plan` are `null`, and `sub` and `exp` are those of the manifest. `graceUntil` is the value of section 8.5. `features`, `warnings` and `revoked` are sorted by the bytes of their UTF-8 text (ascending, shorter first when one is a prefix of the other); `warnings` has no repeats. `limits` is the claim as a JSON object. `state` of a `bundle` is the complete stored state of section 8.7 (`maxIat`, `maxSeenNow`, `revocations`, `maxIatBySub`, `maxPubByChannelName`, `recentReqs`, always all six keys); `state` of a `revocation` is `{ "revocations": { ... } }`. The comparison of two outputs ignores the order of members of objects and respects the order of arrays.

A vector `expected` has exactly the same key set as an output, and each value is equal to the output value.

### 13.5 Deterministic keys, `fabricated` and `build`

- Every key of the vectors derives from two seeds: `seed = SHA-256("marquekey-vectors/v1/" + name + "/mldsa65") || SHA-256("marquekey-vectors/v1/" + name + "/ed25519")` (64 bytes: the first 32 are the ML-DSA-65 seed and the last 32 the Ed25519 seed). `keys.json` lists each key with `name`, `role` (`root`, `issuer`, `instance`), `seed` (hex), `pub` (the public key), `kid` (the thumbprint) and, for roots, `publicKey` (the `mk_pub_` string). The keys of the `composite` vectors use the prefix `marquekey-vectors/v1/composite/` and the same two halves, and `composite/keys.json` has its own form: `seed` states that rule, and each entry of `keys` has `name`, `seed` (the 64 bytes in base64url, not hex) and `publicKey` (the 1984-byte composite public key in base64url, without the `mk_pub_` prefix), with no `role`, `pub` or `kid`. The seeds are public. They are compromised by design and MUST NOT be used for anything but tests. ML-DSA-65 signatures are hedged, so regenerating the vectors gives other signature bytes: the vectors fix the bytes and a verifier only verifies them.
- `fabricated: true` marks vectors that cannot come from a seed (non-canonical signatures, `R` or `A` out of range, small-order keys). They are built by hand and `recipe` states how, with enough detail to reproduce the bytes.
- `build: "dev-root"` marks vectors that need a build that honors `devRoot` (section 11.2). Every other vector uses the default build, including `valid/dev-root-ignored`.

### 13.6 Coverage

The suite `vectors/v1` has 276 vectors in eight categories:

| Category | Covers |
|---|---|
| `valid` | basic license; no limits; certificate `["*"]`; `meta` and `msv`; `meta` of exactly 4096 bytes; a certificate and a leaf with every field at its limit; limit of 2^53 - 1; unknown claim and unknown `term`; second root; `devRoot` honored and ignored; `now` exactly at `nbf - 300`; `iat` in the future (warning); offline response with `nbf = iat - 86400` and a late clock; JSON depth 64; `installed`; request among the recent ones; the boundaries of `clock_rollback` by `maxIat` and by the clock mark `maxSeenNow`; a small clock rollback; a stored state without `maxSeenNow` |
| `grace` | document in grace; `now` exactly at `exp`; certificate in its own grace; `graceUntil` by the certificate; one second before the end |
| `expired` | outside grace; `now` exactly at `graceUntil`; certificate outside its grace; revoked issuer without entitlements; `clock_rollback` by stored and by evaluated `iat` and by the clock mark (a clock held back, a clock set back before `exp` after a read past the grace); the precedence between `issuer_revoked`, `clock_rollback` and `issuer_expired` |
| `errors` | every code of section 10.1 by every rule that produces it: unknown root, product and mode, `crit`, `alg` `EdDSA`, `none` and `HS256`, tampered signatures, swapped or altered `typ`, `kid` and `iss`, duplicate names, base64url padding and extra bits, ceilings, `cnf`, integers with fraction, exponent, `-0` and above 2^53, invalid UTF-8, BOM, lone surrogate, `aud` as an array, header members, bundle shape, sizes, depth 65, `dev` rules, an unknown `leafTyp`, `src` rules, `meta` size and depth, `stale_document`, the Ed25519 rules of the second half (non-canonical `A` and `R`, small-order, `S >= L`), a signature that is not 3373 bytes, a JWS of 98305 bytes, `src` with `/v1/instance/`, `iat > exp` in the leaf and in the certificate, an Id over 128 bytes, and `invalid_config` for `now`, `state`, `instance`, `revokedIssuers`, `installed` and `fromFile`, including `installed` or `fromFile` without `instance` |
| `requests` | every request type valid; configuration errors (unknown `typ`, `product` not an Id, invalid `seenHashes`); expired; other key; `kid`; `lkh` and `alc`; `takeover`; `labels`, including the order-independent map checks; replay; epoch conflicts with and without `takeover`; `returnUrl` grammar; `email`; `hostname` size and characters; `usage` size and values; `want.cap` outside the closed list; the `MK-SIG1` canon with each field altered |
| `revocation` | lists that are ignored (lower `seq`, other root, product or mode, too many entries, an entry outside the IssuerId grammar, broken third part, a tampered stored list, a list stored under the `kid` of another root); lists that apply (union of roots, static list, higher `seq`); the dev root |
| `composite` | a valid signature in each of the five domains; only the ML-DSA-65 half valid; only the Ed25519 half valid; the halves of two messages swapped; another domain; another key; a signature of 3372 and of 3374 bytes; a public key of 1983 bytes; a small-order Ed25519 half and an `S + L` signature; an ML-DSA-65 signature made with the domain as its context; a JWK with `kty` `OKP`; `alg` `EdDSA`; a domain outside the list |
| `artifacts` | valid manifest; altered; other product; expired; 257 files; invalid paths, including a path of 1025 bytes; missing capability; `pub` below stored; re-signed releases; two artifacts of one channel that never block each other; missing `pub`; missing or invalid `name`; no `nbf` and no grace |

### 13.7 Brand vectors

`vectors/brand` holds 31 vectors of `brand+jwt` (section 6.6). The conformance runner of section 14 does not run them: they are read directly by the tests of each verifier and SDK.

- `keys.json` is `{ "seed": ..., "keys": [ ... ] }`. Each key derives from `SHA-256("marquekey-vectors/brand/" + name)` as in section 13.5 and lists `name`, `seed` (hex), `x`, `kid` and, for roots, `publicKey`.
- `index.json` is `{ "version": "brand-v1", "vectors": [ entry, ... ] }`, and each entry has `id`, `file` (relative to `vectors/brand`) and `expected`, a copy of the one in the file.
- A vector file has `id`, `description`, `input` and `expected`. `input` has `bundle`, `product`, `roots`, `now`, `revokedIssuers`, `revocations` (the stored lists, as in section 8.7) and `assets`, an object from each file path to its bytes in base64url.

`expected` has two parts:

| Part | Keys |
|---|---|
| `verifier` | What section 6.6 returns, ignoring `assets`: `result: "valid"` with `warnings`; `result: "expired"` with `reason` and `warnings`; or `result: "error"` with `code` (section 10). |
| `sdk` | What a reference SDK returns after it also checks the files of `assets`: `result: "valid"` with `sub`, `ver`, `brand` and `assets` (the number of signed assets); or `result: "error"` with the `code` of the SDK and, for `invalid_document`, the `cause` (the verifier code). |

`warnings` is sorted as in section 13.4.

## 14. Conformance runner protocol

A conformance runner executes the verifier under test as a child process and exchanges JSON Lines on its standard input and output. A verifier that follows this protocol can be tested by any runner; the reference runners are in `conformance/` (TypeScript) and in the Go module of the format.

**Verifier side.**

- The verifier reads lines from standard input until the end of the input. Blank lines are ignored.
- Each line is plain JSON (RFC 8259, parsed by an ordinary JSON parser; the strict rules of section 3.4 apply only to the JSON inside tokens, and a number such as `1.0` in `input` is read as an ordinary number). Each line is a JSON object `{ "id": <string>, "kind": <string>, "input": <object> }`. The runner never sends `expected`, and it does not send `build`.
- Lines are separated by line feed (0x0A) only; a carriage return just before it is dropped, and no other character (U+2028 and U+2029 included) ends a line. A line that is not a JSON object, or whose `input` is not an object, or whose `kind` is not one of section 13.3, is answered `{ "result": "error", "code": "invalid_config" }`, with the received `id` when the line is an object that has one.
- Both sides MUST write U+2028 and U+2029 inside JSON strings as the escapes `\u2028` and `\u2029`, so that a reader that also splits lines on them (the readline of Node.js and Bun does) never splits a line.
- For each line the verifier writes exactly one line to standard output: a JSON object with `id` equal to the id received, followed by the keys of section 13.4. The verifier MUST write nothing else to standard output (diagnostics go to standard error) and MUST NOT write the answer of a vector before it has read that vector.
- The runner is in lockstep: it sends one line and waits for its answer before it sends the next. A verifier MUST NOT assume it will receive the whole input before it answers.

**Runner side.**

- A vector passes if the answer is valid JSON, an object, has the same `id`, has exactly the keys of `expected` plus `id`, and every value is equal to the expected one (object member order is ignored, array order is not).
- The runner waits at most 2 seconds per vector by default (`--timeout` changes it). A late answer, an answer that is not JSON, an answer with another `id`, or a process that ends makes the vector fail, and the runner restarts the process before the next vector.
- Vectors with `build: "dev-root"` are sent to a second process given with `--dev-root-command <executable> [args...]`. That command names the separate artifact or entry point that was fixed at build or packaging time to honor `devRoot` (a Go binary compiled with the development tag, a TypeScript entry run with the export condition, a separate Python entry module); the other command names the default build. No verifier chooses its build at run time, and flags or environment variables inside one artifact MUST NOT switch it. Without that option those vectors are `SKIP` and the run is not conformant.
- The report has one line `FAIL <id>`, `TIMEOUT <id>` or `SKIP <id>` for each vector that does not pass, with the field differences under every `FAIL` (`  <field>: expected <json>, got <json>`), and a final line `passed N/T, failed F, timed out O, skipped S`.
- The exit code is 0 if every vector passes, 1 if any does not, and 2 for a usage error.

Invocation of the TypeScript runner: `bun conformance/cli.ts [--vectors <dir>] [--timeout <ms>] [--filter <id prefix>] <executable> [args...] [--dev-root-command <executable> [args...]]`.

A verifier implementation that wants to be listed as conformant MUST pass every vector in the categories that its scope requires. A full verifier passes all of them.

## 15. Licensing, name and governance of this specification

- The text of this specification (`SPEC.md`) is licensed under the Creative Commons Attribution 4.0 International license (CC BY 4.0). The test vectors (`vectors/`) are dedicated to the public domain under CC0 1.0 Universal, so that anyone can copy them into their own repository. The reference code is licensed under the Apache License, Version 2.0. Each folder of the package carries its license file.
- The final wording of these licenses and the governance process are pending a legal review. Until the public release only the authors change the format. From the public release a change proposal is numbered, has a public review period of 30 days and MUST include vectors.

## Appendix A. Worked example of the canon

For a `POST` to `/v1/instance/heartbeat` with the body `{"usage":{"seats":4}}`, license `lic_01JB7R1N8C`, instance `lkbQF8DWS48aozkxni-jkvq3zeX1RpErRNR0QIV1otg`, epoch 3, timestamp 1792310400 and nonce `qM5XpZi0Er9QWZYLkmEypw`, the canon is the following nine lines (the line feeds are 0x0A and there is none after the last line):

```text
MK-SIG1
POST
/v1/instance/heartbeat
lic_01JB7R1N8C
lkbQF8DWS48aozkxni-jkvq3zeX1RpErRNR0QIV1otg
3
1792310400
qM5XpZi0Er9QWZYLkmEypw
d2e7b0c8575f10458ad8c50580872f382c0a77d4dfa3cf925fc6385c9d3c208a
```

It is the vector `requests/canon-valid`. The vector `requests/canon-valid-empty-body` has the empty body, whose hash is `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

## Appendix B. Pitfalls found when implementing from this text

These notes are informative.

- Most JSON libraries accept what section 3.4 rejects: duplicate names, lone surrogates, `NaN`, a BOM, depth beyond 64, and numbers like `1.0` or `1e3` for integer claims. Use a parser that keeps the lexeme of numbers and the raw text span of `meta`, or write a small strict parser.
- base64url decoders in standard libraries tolerate missing padding and non-zero trailing bits. Re-encode and compare, or check the last character against the allowed set of the Thumbprint, Nonce, CompositePublicKey and CompositeSignature grammars.
- Generic Ed25519 libraries accept small-order public keys and non-canonical `R`; do the checks of section 4.1 first.
- The order of the checks decides which code is reported. Parse the three parts of the bundle before verifying any signature (section 7, step 6); validate the configuration before the bundle; check shape before ceilings (sections 8.2 step 3.5 to 3.7).
- The bundle `state` in the output is the complete state, not only what changed. On an `expired` status the counters are unchanged, but `revocations` are still the lists kept in this call.
- `max(state.maxIat, doc.iat)` takes the `iat` of the document that is being verified, even if it will not be stored.
- `graceUntil` is returned also for revoked and rolled-back statuses.
- Both halves of a signature are verified even when the first one fails, so the result never depends on the order. A signature with only one valid half, with the halves taken from two messages, or in another domain is `bad_signature`.
