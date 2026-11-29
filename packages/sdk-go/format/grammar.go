package format

import (
	"regexp"
	"strings"
)

type Mode string

const (
	ModeTest Mode = "test"
	ModeLive Mode = "live"
	ModeDev  Mode = "dev"
)

const (
	TypIssuer              = "issuer+jwt"
	TypLicense             = "license+jwt"
	TypRevocation          = "revocation+jwt"
	TypArtifactManifest    = "artifact-manifest+jwt"
	TypBrand               = "brand+jwt"
	TypEmissionReport      = "emission-report+jwt"
	TypIssuerRequest       = "issuer-request+jwt"
	TypActivationRequest   = "activation-request+jwt"
	TypRefreshRequest      = "refresh-request+jwt"
	TypDeactivationRequest = "deactivation-request+jwt"
	TypTrialRequest        = "trial-request+jwt"
	TypTrialClaim          = "trial-claim+jwt"
)

const (
	CapabilityLicenseIssue = "license.issue"
	CapabilityBrandSign    = "brand.sign"
	CapabilityReportSign   = "report.sign"
	CapabilityArtifactSign = "artifact.sign"
)

var issuerCapabilities = []string{CapabilityLicenseIssue, CapabilityBrandSign, CapabilityReportSign, CapabilityArtifactSign}

const (
	limitJWSBytes            = 65536
	limitBundleBytes         = 196608
	limitMetaBytes           = 4096
	limitMetaDepth           = 2
	limitFeatures            = 256
	limitLimits              = 64
	limitUsage               = 32
	limitLabels              = 8
	limitManifestFiles       = 256
	limitKeyBytes            = 128
	limitRoots               = 8
	limitRevocationEntries   = 500
	limitRevokedKidBytes     = 40
	limitQRCompressedBytes   = 1200
	limitQRDecompressedBytes = 65536
	limitQRInflateCeiling    = 1238400
	limitCapabilities        = 16
	limitNameBytes           = 200
	limitHostnameBytes       = 253
	limitVersionBytes        = 64
	limitEmailBytes          = 254
	limitLabelValueBytes     = 64
	limitSourceURLBytes      = 2048
	limitInstallPathBytes    = 1024
	limitSeenHashes          = 10000
	limitRecentReqs          = 8

	clockToleranceSeconds      = 300
	clockRollbackSeconds       = 86400
	devDocumentMaxLifetime     = 2592000
	networkRequestLifetime     = 600
	fileRequestLifetime        = 604800
	trialRequestLifetime       = 3600
	issuerRequestLifetime      = 604800
	anyFeature                 = "*"
	instanceTargetAnchor       = "/v1/instance/"
	bundlePrefix               = "mkb1"
	bundleSeparator            = "~"
	qrPrefix                   = "MKQ1:"
	publicKeyPrefix            = "mk_pub_"
	canonVersion               = "MK-SIG1"
	qrTextMaxLength            = len(qrPrefix) + limitQRCompressedBytes/2*3
	ed25519PublicKeyBytes      = 32
	ed25519SignatureBytes      = 64
	nonceBytes                 = 16
	requestFutureToleranceSecs = clockToleranceSeconds
)

var (
	idPattern          = regexp.MustCompile(`^[A-Za-z0-9_.:-]+$`)
	featurePattern     = regexp.MustCompile(`^[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}$`)
	issuerIDPattern    = regexp.MustCompile(`^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
	releaseIDPattern   = regexp.MustCompile(`^art_[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
	thumbprintPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$`)
	noncePattern       = regexp.MustCompile(`^[A-Za-z0-9_-]{21}[AQgw]$`)
	signaturePattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{85}[AQgw]$`)
	sha256HexPattern   = regexp.MustCompile(`^[0-9a-f]{64}$`)
	slugPattern        = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	printablePattern   = regexp.MustCompile(`^[\x20-\x7E]*$`)
	relativePathRegexp = regexp.MustCompile(`^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`)
	reservedNameRegexp = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$`)
	termIntervalRegexp = regexp.MustCompile(`^P[1-9][0-9]{0,3}[DMY]$`)
	decimalPattern     = regexp.MustCompile(`^(0|[1-9][0-9]*)$`)
	methodPattern      = regexp.MustCompile(`^[A-Z]+$`)
	targetPattern      = regexp.MustCompile(`^[\x21-\x7E]+$`)
	jwsTextPattern     = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)
	bundleTextPattern  = regexp.MustCompile(`^[A-Za-z0-9._~-]*$`)
	sourceURLPattern   = regexp.MustCompile(`^(https://[a-z0-9-]+(\.[a-z0-9-]+)*|http://(localhost|127\.0\.0\.1|\[::1\]))(:([1-9][0-9]{0,4}))?(/[A-Za-z0-9._~-]+)*$`)
	emailPattern       = regexp.MustCompile(`^([A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$`)
)

const (
	RecentReqsMax = limitRecentReqs
	UsageKeysMax  = limitUsage
	KeyBytesMax   = limitKeyBytes
)

func IsCounter(value int64) bool {
	return isCounter(value)
}

func IsThumbprint(value string) bool {
	return isThumbprint(value)
}

func IsLicenseSource(text string) bool {
	return isLicenseSource(text)
}

func IsLimitKey(key string) bool {
	return len(key) <= limitKeyBytes && featurePattern.MatchString(key)
}

var unsignedInstanceRoutes = []string{"activate", "activation-links/redeem", "trial/claim", "challenge", "revocations"}

func isMode(value string) bool {
	return value == string(ModeTest) || value == string(ModeLive) || value == string(ModeDev)
}

func isID(value string) bool {
	return len(value) <= limitKeyBytes && idPattern.MatchString(value)
}

func isIssuerID(value string) bool {
	return issuerIDPattern.MatchString(value)
}

func isThumbprint(value string) bool {
	return thumbprintPattern.MatchString(value)
}

func isSlug(value string) bool {
	return slugPattern.MatchString(value)
}

func isSourceURL(text string) bool {
	if len(text) > limitSourceURLBytes {
		return false
	}
	match := sourceURLPattern.FindStringSubmatch(text)
	if match == nil {
		return false
	}
	port := match[5]
	return port == "" || len(port) < 5 || port <= "65535"
}

func isLicenseSource(text string) bool {
	return isSourceURL(text) && !strings.Contains(text+"/", instanceTargetAnchor)
}

func isRelativePath(path string) bool {
	if !relativePathRegexp.MatchString(path) {
		return false
	}
	for _, segment := range strings.Split(path, "/") {
		if segment == "." || segment == ".." {
			return false
		}
	}
	return true
}

func isInstallPath(path string) bool {
	if len(path) > limitInstallPathBytes || !isRelativePath(path) {
		return false
	}
	for _, segment := range strings.Split(path, "/") {
		if strings.HasSuffix(segment, ".") || reservedNameRegexp.MatchString(segment) {
			return false
		}
	}
	return true
}

type Term struct {
	Kind     string
	Interval string
}

const (
	TermSubscription = "subscription"
	TermPerpetual    = "perpetual"
	TermTrial        = "trial"
	TermFixed        = "fixed"
)

func termOf(kind string, interval string, hasInterval bool) Term {
	switch {
	case kind == TermPerpetual || kind == TermTrial:
		return Term{Kind: kind}
	case kind == TermSubscription && hasInterval && termIntervalRegexp.MatchString(interval):
		return Term{Kind: kind, Interval: interval}
	}
	return Term{Kind: TermFixed}
}

func metaDepth(value any) int {
	const infinite = 1 << 30
	switch typed := value.(type) {
	case []any:
		for _, entry := range typed {
			switch entry.(type) {
			case []any, *jsonObject:
				return infinite
			}
		}
		return 0
	case *jsonObject:
		deepest := 0
		for _, name := range typed.names {
			deepest = max(deepest, metaDepth(typed.members[name]))
		}
		return min(infinite, 1+deepest)
	}
	return 0
}
