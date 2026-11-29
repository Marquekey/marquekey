// Package format is the Go reference implementation of the Marquekey open
// license format: it verifies and signs issuer certificates, licenses,
// artifact manifests and revocation lists inside mkb1 bundles, verifies and
// creates the signed requests of an instance (activation, refresh,
// deactivation, trial and issuer requests and the MK-SIG1 canon), all signed
// with mldsa65-ed25519, and evaluates the stored state of section 8.7 of
// SPEC.md, including the clock high-water mark.
//
// It behaves byte for byte like the TypeScript verifier @marquekey/format/verify:
// both pass the same vectors and the same differential fuzzer. The normative
// text is packages/format/SPEC.md. A development root is honored only in a
// build with the marquekeydev tag.
package format
