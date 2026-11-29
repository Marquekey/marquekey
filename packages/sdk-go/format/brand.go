package format

import (
	"encoding/json"
	"strings"
)

type BrandAsset struct {
	Kind   string `json:"kind"`
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

type BrandClaims struct {
	Iss    string          `json:"iss"`
	Aud    string          `json:"aud"`
	Mod    Mode            `json:"mod"`
	Sub    string          `json:"sub"`
	Ver    int64           `json:"ver"`
	Iat    int64           `json:"iat"`
	Nbf    int64           `json:"nbf"`
	Exp    int64           `json:"exp"`
	Brand  json.RawMessage `json:"brand"`
	Assets []BrandAsset    `json:"assets"`
}

func readBrandAsset(value any) (BrandAsset, error) {
	entry, err := readObject(value)
	if err != nil {
		return BrandAsset{}, err
	}
	path, ok := entry.claim("path").(string)
	if !ok || !isRelativePath(path) {
		return BrandAsset{}, fail(ErrMalformed)
	}
	sha, ok := entry.claim("sha256").(string)
	if !ok || !sha256HexPattern.MatchString(sha) {
		return BrandAsset{}, fail(ErrMalformed)
	}
	kind, err := readID(entry.claim("kind"))
	if err != nil {
		return BrandAsset{}, err
	}
	return BrandAsset{Kind: kind, Path: path, SHA256: sha}, nil
}

func readBrandClaims(payload *jsonObject, common leafCommon) (BrandClaims, error) {
	claims := BrandClaims{Iss: common.iss, Aud: common.aud, Mod: common.mod}
	var err error
	if claims.Sub, err = readID(payload.claim("sub")); err != nil {
		return claims, err
	}
	if claims.Ver, err = readInteger(payload.claim("ver")); err != nil {
		return claims, err
	}
	entries, ok := payload.claim("assets").([]any)
	if claims.Ver == 0 || !ok {
		return claims, fail(ErrMalformed)
	}
	if claims.Iat, claims.Nbf, claims.Exp, err = readDates(payload); err != nil {
		return claims, err
	}
	claims.Assets = make([]BrandAsset, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for _, entry := range entries {
		asset, err := readBrandAsset(entry)
		if err != nil {
			return claims, err
		}
		claims.Assets = append(claims.Assets, asset)
	}
	for _, asset := range claims.Assets {
		folded := strings.ToLower(asset.Path)
		if seen[folded] {
			return claims, fail(ErrMalformed)
		}
		seen[folded] = true
	}
	brand, err := readObject(payload.claim("brand"))
	if err != nil {
		return claims, err
	}
	claims.Brand = json.RawMessage(brand.raw)
	return claims, nil
}

func verifyBrand(token string, certificate verifiedCertificate, context leafContext) (BrandClaims, []Warning, error) {
	payload, common, err := verifyLeafEnvelope(token, TypBrand, certificate, context.config)
	if err != nil {
		return BrandClaims{}, nil, err
	}
	claims, err := readBrandClaims(payload, common)
	if err != nil {
		return BrandClaims{}, nil, err
	}
	warnings, err := checkLeafDates(claims.Mod, claims.Iat, claims.Nbf, claims.Exp, certificate.claims, context.now, context.installed)
	if err != nil {
		return BrandClaims{}, nil, err
	}
	return claims, warnings, nil
}
