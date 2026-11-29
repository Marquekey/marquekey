// Package marquekey verifies Marquekey licenses offline and keeps them
// current with the license server: activation, refresh, heartbeat,
// deactivation, trials, usage and artifacts.
//
// Licenses and instance requests are signed with mldsa65-ed25519, so the SDK
// needs Go 1.27 or later. The FIPS 140-3 module v1.0.0 (GOFIPS140=v1.0.0) has
// no ML-DSA-65: there every entry point fails with invalid_config and the
// cause runtime_without_mldsa, and the stored license is not read or changed.
//
// The instance identity is a composite seed kept in the storage; its public
// key and thumbprint are recomputed from the seed on every load. An instance
// without network activates, refreshes and deactivates with
// License.OfflineRequest and License.InstallBundle, by file or by text.
package marquekey
