package marquekeyhttp

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"

	"marquekey.com/go"
)

const (
	LicenseStateHeader = "Marquekey-License-State"
	featureMessageKey  = "feature_not_licensed"
	defaultLocale      = "en"
)

var (
	repeatedSpaces     = regexp.MustCompile(` {2,}`)
	spaceBeforeSymbols = regexp.MustCompile(` +([.,])`)
)

type refusal struct {
	Code       string  `json:"code"`
	Feature    string  `json:"feature"`
	UpgradeURL *string `json:"upgradeUrl"`
	Message    string  `json:"message"`
}

type Option func(*options)

type options struct {
	vendorName string
	locale     string
}

func WithVendorName(name string) Option {
	return func(o *options) { o.vendorName = name }
}

func WithLocale(locale string) Option {
	return func(o *options) { o.locale = locale }
}

func resolveLocale(requested string) string {
	language := strings.ToLower(strings.ReplaceAll(strings.TrimSpace(requested), "_", "-"))
	if language == "" {
		return defaultLocale
	}
	for _, locale := range messageLocales {
		if strings.ToLower(locale) == language {
			return locale
		}
	}
	base, _, _ := strings.Cut(language, "-")
	for _, locale := range messageLocales {
		if localeBase, _, _ := strings.Cut(strings.ToLower(locale), "-"); localeBase == base {
			return locale
		}
	}
	return defaultLocale
}

func requestedLocale(r *http.Request, configured string) string {
	if configured != "" {
		return configured
	}
	first, _, _ := strings.Cut(r.Header.Get("Accept-Language"), ",")
	tag, _, _ := strings.Cut(first, ";")
	return tag
}

func messageOf(locale string, vendorName string, feature string, upgradeURL string) string {
	template := messageCatalog[resolveLocale(locale)][featureMessageKey]
	text := strings.NewReplacer("{feature}", feature, "{vendorName}", vendorName, "{upgradeUrl}", upgradeURL).Replace(template)
	return spaceBeforeSymbols.ReplaceAllString(repeatedSpaces.ReplaceAllString(text, " "), "$1")
}

func RequireFeature(license *marquekey.License, feature marquekey.Feature, opts ...Option) func(http.Handler) http.Handler {
	var settings options
	for _, apply := range opts {
		apply(&settings)
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !license.Has(feature) {
				upgradeURL := license.UpgradeURL(feature)
				body := refusal{Code: string(marquekey.CodeFeatureNotLicensed), Feature: feature, Message: messageOf(requestedLocale(r, settings.locale), settings.vendorName, feature, upgradeURL)}
				if upgradeURL != "" {
					body.UpgradeURL = &upgradeURL
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusPaymentRequired)
				_ = json.NewEncoder(w).Encode(body)
				return
			}
			if license.State() == marquekey.StateGrace {
				w.Header().Set(LicenseStateHeader, string(marquekey.StateGrace))
			}
			next.ServeHTTP(w, r)
		})
	}
}
