package marquekey

import (
	"crypto/ed25519"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"marquekey.com/go/format"
)

const (
	requestTimeout       = 5 * time.Second
	maxRoots             = 8
	instanceTargetAnchor = "/v1/instance/"
	publicKeyPrefix      = "mk_pub_"
	configProbeProduct   = "prod_config"
)

var (
	unsafePathChars = regexp.MustCompile(`[^A-Za-z0-9_-]`)
	productVersion  = regexp.MustCompile(`^[\x20-\x7E]{0,64}$`)
)

type settings struct {
	product        string
	roots          []string
	mode           format.Mode
	devRoot        string
	devRootIgnored bool
	server         string
	storage        Storage
	upgradeURL     string
	autoRefresh    bool
	clock          func() time.Time
	revokedIssuers []string
	timeout        time.Duration
	version        string
}

func isServerURL(text string) bool {
	return format.IsLicenseSource(text)
}

func serverURLOf(text string, field string) (string, error) {
	trimmed := strings.TrimRight(text, "/")
	if !isServerURL(trimmed) {
		return "", invalidConfig(field, nil)
	}
	return trimmed, nil
}

func modeOf(publicKey string) format.Mode {
	for _, mode := range []format.Mode{format.ModeTest, format.ModeLive, format.ModeDev} {
		if strings.HasPrefix(publicKey, publicKeyPrefix+string(mode)+"_") {
			return mode
		}
	}
	return ""
}

func acceptsConfig(options format.BundleOptions) bool {
	_, err := format.VerifyBundle("", options)
	var formatErr *format.Error
	return !errors.As(err, &formatErr) || formatErr.Code != format.ErrInvalidConfig
}

func rootsMode(roots []string) (format.Mode, bool) {
	mode := modeOf(roots[0])
	return mode, acceptsConfig(format.BundleOptions{Product: configProbeProduct, Roots: roots})
}

func placeholderRoot() string {
	public, _, _ := ed25519.GenerateKey(nil)
	encoded, _ := format.EncodePublicKey(format.ModeTest, public)
	return encoded
}

func settingsOf(cfg Config) (*settings, error) {
	if cfg.Product == "" {
		return nil, invalidConfig("Product", nil)
	}
	if len(cfg.PublicKeys) > maxRoots {
		return nil, invalidConfig("PublicKeys", nil)
	}
	roots := slices.DeleteFunc(slices.Clone(cfg.PublicKeys), func(root string) bool { return root == "" })
	mode, verifierRoots := format.ModeTest, roots
	if len(roots) == 0 {
		verifierRoots = []string{placeholderRoot()}
	} else {
		var ok bool
		if mode, ok = rootsMode(roots); !ok {
			return nil, invalidConfig("PublicKeys", nil)
		}
	}
	probe := format.BundleOptions{Product: cfg.Product, Roots: verifierRoots}
	if !acceptsConfig(probe) {
		return nil, invalidConfig("Product", nil)
	}
	probe.RevokedIssuers = append([]string(nil), cfg.RevokedIssuers...)
	if !acceptsConfig(probe) {
		return nil, invalidConfig("RevokedIssuers", nil)
	}
	if !productVersion.MatchString(cfg.Version) {
		return nil, invalidConfig("Version", nil)
	}
	acceptsDevRoot := cfg.DevPublicKey != "" && devRootHonored
	if acceptsDevRoot && (modeOf(cfg.DevPublicKey) != format.ModeDev || !acceptsConfig(format.BundleOptions{Product: cfg.Product, Roots: verifierRoots, DevRoot: cfg.DevPublicKey})) {
		return nil, invalidConfig("DevPublicKey", nil)
	}
	result := &settings{
		product:        cfg.Product,
		roots:          roots,
		mode:           mode,
		devRootIgnored: cfg.DevPublicKey != "" && !devRootHonored,
		storage:        cfg.Storage,
		upgradeURL:     cfg.UpgradeURL,
		autoRefresh:    cfg.AutoRefresh,
		clock:          cfg.Clock,
		revokedIssuers: probe.RevokedIssuers,
		timeout:        requestTimeout,
		version:        cfg.Version,
	}
	if acceptsDevRoot {
		result.roots, result.devRoot = verifierRoots, cfg.DevPublicKey
	}
	if cfg.Server != "" {
		server, err := serverURLOf(cfg.Server, "Server")
		if err != nil {
			return nil, err
		}
		result.server = server
	}
	if result.clock == nil {
		result.clock = time.Now
	}
	if result.storage == nil {
		result.storage = FileStorage(defaultDir + "/" + unsafePathChars.ReplaceAllString(cfg.Product, "_"))
	}
	return result, nil
}
