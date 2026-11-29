package format

import (
	"slices"
	"sort"
)

type BundleOptions struct {
	Product        string
	Roots          []string
	DevRoot        string
	Instance       string
	RevokedIssuers []string
	Now            int64
	State          State
	Installed      bool
	FromFile       bool
}

type Verification struct {
	Status      Status
	Reason      ExpiredReason
	GraceUntil  int64
	Warnings    []Warning
	Certificate CertificateClaims
	State       State
}

type LicenseVerification struct {
	Verification
	License  LicenseClaims
	Features []string
	Limits   map[string]int64
}

type ArtifactManifestVerification struct {
	Verification
	Manifest ArtifactManifestClaims
}

type BrandVerification struct {
	Verification
	Brand BrandClaims
}

type RevocationListOptions struct {
	Product     string
	Roots       []string
	Mod         Mode
	Revocations map[string]StoredRevocation
}

type RevocationListVerification struct {
	Revoked     []string
	Revocations map[string]StoredRevocation
	Warnings    []Warning
}

type warningSet map[Warning]bool

func (w warningSet) sorted() []Warning {
	list := make([]Warning, 0, len(w))
	for warning := range w {
		list = append(list, warning)
	}
	slices.Sort(list)
	return list
}

func resolveRoots(texts []string) ([]trustedRoot, Mode, error) {
	if len(texts) == 0 || len(texts) > limitRoots {
		return nil, "", fail(ErrInvalidConfig)
	}
	roots := make([]trustedRoot, 0, len(texts))
	for _, text := range texts {
		root, err := decodePublicKey(text)
		if err != nil {
			return nil, "", err
		}
		roots = append(roots, root)
	}
	mode := roots[0].mode
	if mode == ModeDev || slices.ContainsFunc(roots, func(root trustedRoot) bool { return root.mode != mode }) {
		return nil, "", fail(ErrInvalidConfig)
	}
	return roots, mode, nil
}

func resolveConfig(options BundleOptions, honorDevRoot bool) (resolvedConfig, []trustedRoot, error) {
	invalid := fail(ErrInvalidConfig)
	if !isID(options.Product) {
		return resolvedConfig{}, nil, invalid
	}
	if options.Instance != "" && !isThumbprint(options.Instance) {
		return resolvedConfig{}, nil, invalid
	}
	if !isCounter(options.Now) || !options.State.valid() {
		return resolvedConfig{}, nil, invalid
	}
	for _, kid := range options.RevokedIssuers {
		if !isIssuerID(kid) {
			return resolvedConfig{}, nil, invalid
		}
	}
	roots, mode, err := resolveRoots(options.Roots)
	if err != nil {
		return resolvedConfig{}, nil, err
	}
	config := resolvedConfig{product: options.Product, mode: mode, roots: roots, instance: options.Instance}
	if !honorDevRoot {
		return config, roots, nil
	}
	devRoot, err := decodePublicKey(options.DevRoot)
	if err != nil || devRoot.mode != ModeDev {
		return resolvedConfig{}, nil, invalid
	}
	if slices.ContainsFunc(roots, func(root trustedRoot) bool { return root.kid == devRoot.kid }) {
		return resolvedConfig{}, nil, invalid
	}
	config.roots = append(slices.Clone(roots), devRoot)
	return config, roots, nil
}

type keptList struct {
	claims RevocationClaims
	token  string
}

func revocationsByRoot(stored map[string]StoredRevocation, bundled string, hasBundled bool, product string, roots []trustedRoot, knownKids []string, warnings warningSet) map[string]keptList {
	kept := map[string]keptList{}
	for kid, entry := range stored {
		if !slices.Contains(knownKids, kid) {
			continue
		}
		claims, err := verifyRevocation(entry.Token, product, roots)
		if err != nil || claims.Iss != kid {
			warnings[WarningRevocationIgnored] = true
			continue
		}
		kept[kid] = keptList{claims: claims, token: entry.Token}
	}
	if !hasBundled {
		return kept
	}
	claims, err := verifyRevocation(bundled, product, roots)
	if err != nil {
		warnings[WarningRevocationIgnored] = true
		return kept
	}
	if previous, ok := kept[claims.Iss]; !ok || claims.Seq > previous.claims.Seq {
		kept[claims.Iss] = keptList{claims: claims, token: bundled}
	}
	return kept
}

func revokedBy(kept map[string]keptList, leafMode Mode, static []string) map[string]bool {
	revoked := map[string]bool{}
	for _, kid := range static {
		revoked[kid] = true
	}
	for _, list := range kept {
		if list.claims.Mod != leafMode {
			continue
		}
		for _, entry := range list.claims.Revoked {
			revoked[entry.Kid] = true
		}
	}
	return revoked
}

func storedOf(kept map[string]keptList) map[string]StoredRevocation {
	stored := make(map[string]StoredRevocation, len(kept))
	for kid, list := range kept {
		stored[kid] = StoredRevocation{Seq: list.claims.Seq, Token: list.token}
	}
	return stored
}

type chain struct {
	config      resolvedConfig
	certificate verifiedCertificate
	parts       BundleParts
	standard    []trustedRoot
	warnings    warningSet
}

func verifyChain(bundle string, options BundleOptions, leafTyp, capability string) (chain, error) {
	warnings := warningSet{}
	honorDevRoot := options.DevRoot != "" && devRootHonored
	if options.DevRoot != "" && !honorDevRoot {
		warnings[WarningDevRootIgnored] = true
	}
	config, standard, err := resolveConfig(options, honorDevRoot)
	if err != nil {
		return chain{}, err
	}
	parts, err := parseBundle(bundle, leafTyp)
	if err != nil {
		return chain{}, err
	}
	certificate, err := verifyCertificate(parts.Certificate, config, capability, options.Now, options.Installed)
	if err != nil {
		return chain{}, err
	}
	for _, warning := range certificate.warnings {
		warnings[warning] = true
	}
	return chain{config: config, certificate: certificate, parts: parts, standard: standard, warnings: warnings}, nil
}

func (c chain) revoked(options BundleOptions, leafMode Mode) (map[string]bool, map[string]StoredRevocation) {
	knownKids := make([]string, 0, len(c.config.roots))
	for _, root := range c.config.roots {
		knownKids = append(knownKids, root.kid)
	}
	kept := revocationsByRoot(options.State.Revocations, c.parts.Revocation, c.parts.Revocation != "", options.Product, c.standard, knownKids, c.warnings)
	return revokedBy(kept, leafMode, options.RevokedIssuers), storedOf(kept)
}

func (c chain) verification(status DocumentState, state State) Verification {
	return Verification{
		Status:      status.Status,
		Reason:      status.Reason,
		GraceUntil:  status.GraceUntil,
		Warnings:    c.warnings.sorted(),
		Certificate: c.certificate.claims,
		State:       state,
	}
}

func VerifyBundle(bundle string, options BundleOptions) (*LicenseVerification, error) {
	if (options.Installed || options.FromFile) && options.Instance == "" {
		return nil, fail(ErrInvalidConfig)
	}
	c, err := verifyChain(bundle, options, TypLicense, CapabilityLicenseIssue)
	if err != nil {
		return nil, err
	}
	context := leafContext{config: c.config, now: options.Now, installed: options.Installed, fromFile: options.FromFile, recentReqs: options.State.RecentReqs}
	license, warnings, err := verifyLicense(c.parts.Leaf, c.certificate, context)
	if err != nil {
		return nil, err
	}
	for _, warning := range warnings {
		c.warnings[warning] = true
	}
	revoked, stored := c.revoked(options, license.Mod)
	isRevoked := revoked[c.certificate.claims.Sub]
	if !options.Installed && !isRevoked && isStale(options.State, license.Sub, license.Iat) {
		return nil, fail(ErrStaleDocument)
	}
	document := DatedDocument{Iat: license.Iat, Exp: license.Exp, Grace: license.Grace}
	status, state := evaluateBound(document, license.Req, c.certificate.claims, isRevoked, options)
	state.Revocations = stored
	if status.Status != StatusExpired {
		state.remember(license.Sub, license.Iat)
	}
	state.observe(options.Now, status.GraceUntil)
	result := &LicenseVerification{
		Verification: c.verification(status, state),
		License:      license,
		Features:     license.Features,
		Limits:       license.Limits,
	}
	if status.Reason == ReasonIssuerRevoked {
		result.Features, result.Limits = []string{}, map[string]int64{}
	}
	return result, nil
}

func VerifyArtifactManifestBundle(bundle string, options BundleOptions) (*ArtifactManifestVerification, error) {
	c, err := verifyChain(bundle, options, TypArtifactManifest, CapabilityArtifactSign)
	if err != nil {
		return nil, err
	}
	context := leafContext{config: c.config, now: options.Now, installed: options.Installed}
	manifest, warnings, err := verifyArtifactManifest(c.parts.Leaf, c.certificate, context)
	if err != nil {
		return nil, err
	}
	for _, warning := range warnings {
		c.warnings[warning] = true
	}
	revoked, stored := c.revoked(options, manifest.Mod)
	isRevoked := revoked[c.certificate.claims.Sub]
	channelName := manifest.Channel + "/" + manifest.Name
	if !options.Installed && !isRevoked {
		storedPub, ok := options.State.MaxPubByChannelName[channelName]
		if ok && manifest.Pub < storedPub || isStale(options.State, manifest.Sub, manifest.Iat) {
			return nil, fail(ErrStaleDocument)
		}
	}
	status := EvaluateDocumentState(DatedDocument{Iat: manifest.Iat, Exp: manifest.Exp}, c.certificate.claims, isRevoked, options.State, options.Now)
	state := options.State.clone()
	state.Revocations = stored
	if status.Status != StatusExpired {
		state.remember(manifest.Sub, manifest.Iat)
		state.MaxPubByChannelName[channelName] = max(state.MaxPubByChannelName[channelName], manifest.Pub)
	}
	state.observe(options.Now, status.GraceUntil)
	return &ArtifactManifestVerification{Verification: c.verification(status, state), Manifest: manifest}, nil
}

func VerifyBrandBundle(bundle string, options BundleOptions) (*BrandVerification, error) {
	c, err := verifyChain(bundle, options, TypBrand, CapabilityBrandSign)
	if err != nil {
		return nil, err
	}
	context := leafContext{config: c.config, now: options.Now}
	brand, warnings, err := verifyBrand(c.parts.Leaf, c.certificate, context)
	if err != nil {
		return nil, err
	}
	for _, warning := range warnings {
		c.warnings[warning] = true
	}
	revoked, stored := c.revoked(options, brand.Mod)
	isRevoked := revoked[c.certificate.claims.Sub]
	if !isRevoked && isStale(options.State, brand.Sub, brand.Iat) {
		return nil, fail(ErrStaleDocument)
	}
	status := EvaluateDocumentState(DatedDocument{Iat: brand.Iat, Exp: brand.Exp}, c.certificate.claims, isRevoked, options.State, options.Now)
	state := options.State.clone()
	state.Revocations = stored
	if status.Status != StatusExpired {
		state.remember(brand.Sub, brand.Iat)
	}
	state.observe(options.Now, status.GraceUntil)
	return &BrandVerification{Verification: c.verification(status, state), Brand: brand}, nil
}

func VerifyRevocationList(token string, options RevocationListOptions) (*RevocationListVerification, error) {
	if !isMode(string(options.Mod)) || !isValidRevocations(options.Revocations) || !isID(options.Product) {
		return nil, fail(ErrInvalidConfig)
	}
	roots, _, err := resolveRoots(options.Roots)
	if err != nil {
		return nil, err
	}
	knownKids := make([]string, 0, len(roots))
	for _, root := range roots {
		knownKids = append(knownKids, root.kid)
	}
	warnings := warningSet{}
	kept := revocationsByRoot(options.Revocations, token, true, options.Product, roots, knownKids, warnings)
	revoked := revokedBy(kept, options.Mod, nil)
	list := make([]string, 0, len(revoked))
	for kid := range revoked {
		list = append(list, kid)
	}
	sort.Strings(list)
	return &RevocationListVerification{Revoked: list, Revocations: storedOf(kept), Warnings: warnings.sorted()}, nil
}
