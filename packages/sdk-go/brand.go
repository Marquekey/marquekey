package marquekey

import (
	"context"
	"crypto/sha256"
	"encoding/hex"

	"marquekey.com/go/format"
)

func storedRevocations(ctx context.Context, s *settings) (map[string]format.StoredRevocation, error) {
	stored, err := s.storage.Read(ctx)
	if err != nil {
		return nil, invalidConfig("Storage", err)
	}
	if stored == nil {
		return nil, nil
	}
	saved, err := decodeState(stored.Data, s.product)
	if err != nil {
		return nil, err
	}
	return saved.Revocations, nil
}

func assertSignedAssets(claims format.BrandClaims, assets map[string][]byte) error {
	if len(assets) != len(claims.Assets) {
		return sdkError(CodeArtifactIntegrityFailed, nil, 0)
	}
	for _, asset := range claims.Assets {
		bytes, ok := assets[asset.Path]
		digest := sha256.Sum256(bytes)
		if !ok || hex.EncodeToString(digest[:]) != asset.SHA256 {
			return sdkError(CodeArtifactIntegrityFailed, nil, 0)
		}
	}
	return nil
}

func VerifyBrand(ctx context.Context, cfg Config, bundle string, assets map[string][]byte) (*format.BrandClaims, error) {
	s, err := settingsOf(cfg)
	if err != nil {
		return nil, err
	}
	revocations, err := storedRevocations(ctx, s)
	if err != nil {
		return nil, err
	}
	result, err := format.VerifyBrandBundle(bundle, format.BundleOptions{
		Product:        s.product,
		Roots:          s.roots,
		RevokedIssuers: s.revokedIssuers,
		Now:            s.clock().Unix(),
		State:          format.State{Revocations: revocations},
	})
	if err != nil {
		return nil, documentFailure(err)
	}
	for _, warning := range result.Warnings {
		developerWarning(string(warning))
	}
	if result.Status == format.StatusExpired {
		return nil, sdkError(expiredToSDK[result.Reason], map[string]string{"date": isoOf(result.Brand.Exp)}, 0)
	}
	if err := assertSignedAssets(result.Brand, assets); err != nil {
		return nil, err
	}
	return &result.Brand, nil
}
