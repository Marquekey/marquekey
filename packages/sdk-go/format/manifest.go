package format

import (
	"crypto/ed25519"
	"strings"
)

type ArtifactFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

type ArtifactManifestClaims struct {
	Iss     string         `json:"iss"`
	Aud     string         `json:"aud"`
	Mod     Mode           `json:"mod"`
	Sub     string         `json:"sub"`
	Name    string         `json:"name"`
	Iat     int64          `json:"iat"`
	Nbf     *int64         `json:"nbf,omitempty"`
	Exp     int64          `json:"exp"`
	Version string         `json:"version"`
	Channel string         `json:"channel"`
	Pub     int64          `json:"pub"`
	Files   []ArtifactFile `json:"files"`
}

func readArtifactFile(value any) (ArtifactFile, error) {
	entry, err := readObject(value)
	if err != nil {
		return ArtifactFile{}, err
	}
	path, ok := entry.claim("path").(string)
	if !ok || !isInstallPath(path) {
		return ArtifactFile{}, fail(ErrMalformed)
	}
	sha, ok := entry.claim("sha256").(string)
	if !ok || !sha256HexPattern.MatchString(sha) {
		return ArtifactFile{}, fail(ErrMalformed)
	}
	size, err := readInteger(entry.claim("size"))
	if err != nil {
		return ArtifactFile{}, err
	}
	return ArtifactFile{Path: path, Size: size, SHA256: sha}, nil
}

func readArtifactManifestClaims(payload *jsonObject, common leafCommon) (ArtifactManifestClaims, error) {
	claims := ArtifactManifestClaims{Iss: common.iss, Aud: common.aud, Mod: common.mod}
	var err error
	if claims.Sub, err = readID(payload.claim("sub")); err != nil {
		return claims, err
	}
	if claims.Iat, err = readInteger(payload.claim("iat")); err != nil {
		return claims, err
	}
	if claims.Exp, err = readInteger(payload.claim("exp")); err != nil {
		return claims, err
	}
	nbf := claims.Iat
	if value, ok := payload.get("nbf"); ok {
		if nbf, err = readInteger(value); err != nil {
			return claims, err
		}
	}
	claims.Nbf = &nbf
	if !releaseIDPattern.MatchString(claims.Sub) || claims.Iat > claims.Exp || nbf > claims.Exp {
		return claims, fail(ErrMalformed)
	}
	if claims.Name, err = readSlug(payload.claim("name")); err != nil {
		return claims, err
	}
	if claims.Version, err = readPrintable(payload.claim("version"), limitVersionBytes); err != nil {
		return claims, err
	}
	if claims.Version == "" {
		return claims, fail(ErrMalformed)
	}
	if claims.Channel, err = readSlug(payload.claim("channel")); err != nil {
		return claims, err
	}
	if claims.Pub, err = readInteger(payload.claim("pub")); err != nil {
		return claims, err
	}
	entries, ok := payload.claim("files").([]any)
	if !ok {
		return claims, fail(ErrMalformed)
	}
	if len(entries) > limitManifestFiles {
		return claims, fail(ErrTooLarge)
	}
	claims.Files = make([]ArtifactFile, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for _, entry := range entries {
		file, err := readArtifactFile(entry)
		if err != nil {
			return claims, err
		}
		claims.Files = append(claims.Files, file)
	}
	for _, file := range claims.Files {
		folded := strings.ToLower(file.Path)
		if seen[folded] {
			return claims, fail(ErrMalformed)
		}
		seen[folded] = true
	}
	return claims, nil
}

func verifyArtifactManifest(token string, certificate verifiedCertificate, context leafContext) (ArtifactManifestClaims, []Warning, error) {
	payload, common, err := verifyLeafEnvelope(token, TypArtifactManifest, certificate, context.config)
	if err != nil {
		return ArtifactManifestClaims{}, nil, err
	}
	claims, err := readArtifactManifestClaims(payload, common)
	if err != nil {
		return ArtifactManifestClaims{}, nil, err
	}
	warnings, err := checkLeafDates(claims.Mod, claims.Iat, *claims.Nbf, claims.Exp, certificate.claims, context.now, context.installed)
	if err != nil {
		return ArtifactManifestClaims{}, nil, err
	}
	return claims, warnings, nil
}

func SignArtifactManifest(claims ArtifactManifestClaims, issuerPrivateKey ed25519.PrivateKey) (string, error) {
	claims.Files = nonNil(claims.Files)
	return signAndReread(TypArtifactManifest, claims.Iss, claims, issuerPrivateKey, func(payload *jsonObject) error {
		common, err := readLeafCommon(payload)
		if err != nil {
			return err
		}
		_, err = readArtifactManifestClaims(payload, common)
		return err
	})
}
