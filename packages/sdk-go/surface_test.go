package marquekey_test

import (
	"context"
	"errors"
	"testing"

	"marquekey.com/go"
	"marquekey.com/go/format"
)

type licenseSurface interface {
	State() marquekey.State
	Reason() string
	ServerStatus() string
	ServerReason() string
	Has(feature string) bool
	Limit(key string) (int64, bool)
	Require(feature string) error
	Metadata(v any) error
	UpgradeURL(feature string) string
	OnChange(cb func(next *marquekey.License)) (cancel func())
	Refresh(ctx context.Context, reason string) error
	SetServer(ctx context.Context, url string) error
	Activate(ctx context.Context, key string) error
	Deactivate(ctx context.Context) error
	ReportUsage(counters map[string]int64)
	OfflineRequest(kind string, opts ...marquekey.OfflineOptions) (string, error)
	InstallBundle(text string) error
	Borrow(ctx context.Context, seconds int64) error
	Release(ctx context.Context) error
	MarkRestored(ctx context.Context) error
	ConfirmTakeover(ctx context.Context) error
	CheckUpdate(ctx context.Context, slug string, channel string) (*marquekey.Update, error)
	Download(ctx context.Context, file string, dst string) error
	Close()
}

var (
	_ licenseSurface = (*marquekey.License)(nil)

	_ func(context.Context, marquekey.Config) (*marquekey.License, error)                             = marquekey.Load
	_ func(marquekey.Config, marquekey.TrialOptions) (string, error)                                  = marquekey.TrialURL
	_ func(context.Context, marquekey.Config) (*marquekey.License, error)                             = marquekey.ClaimTrial
	_ func(context.Context, marquekey.Config, string) (*marquekey.License, error)                     = marquekey.RedeemActivationCode
	_ func(context.Context, marquekey.Config, string, map[string][]byte) (*format.BrandClaims, error) = marquekey.VerifyBrand
	_ func(string) marquekey.Storage                                                                  = marquekey.FileStorage
	_ func() marquekey.Storage                                                                        = marquekey.MemoryStorage
	_ error                                                                                           = (*marquekey.FeatureNotLicensedError)(nil)
	_ error                                                                                           = (*marquekey.Error)(nil)
	_ string                                                                                          = marquekey.Config{}.Version
	_ marquekey.OfflineOptions                                                                        = marquekey.OfflineOptions{Key: "", Takeover: false, QR: false}
)

func TestStatesUseTheSameValuesAsTheTypeScriptSDK(t *testing.T) {
	got := []marquekey.State{
		marquekey.StateValid,
		marquekey.StateGrace,
		marquekey.StateExpired,
		marquekey.StateUnlicensed,
		marquekey.StatePaused,
	}
	want := []string{"valid", "grace", "expired", "unlicensed", "paused"}
	for i, state := range got {
		if string(state) != want[i] {
			t.Errorf("state %d = %q, want %q", i, state, want[i])
		}
	}
}

func TestCodegenConstantsAreAcceptedWhereTheSDKTakesFeatureAndLimitNames(t *testing.T) {
	const featureSSO = marquekey.Feature("sso")
	const limitSeats = marquekey.LimitKey("seats")
	var lic licenseSurface = &marquekey.License{}
	_ = lic.Has(featureSSO)
	_, _ = lic.Limit(limitSeats)
}

func TestFeatureNotLicensedErrorIsFoundWithErrorsAs(t *testing.T) {
	var err error = &marquekey.FeatureNotLicensedError{
		Code:       marquekey.CodeFeatureNotLicensed,
		Feature:    "sso",
		UpgradeURL: "https://store.acme.com/acme/buy?feature=sso",
	}
	var target *marquekey.FeatureNotLicensedError
	if !errors.As(err, &target) || target.UpgradeURL == "" {
		t.Fatalf("errors.As did not find the upgrade url in %v", err)
	}
	if err.Error() != "marquekey: feature_not_licensed: sso" {
		t.Errorf("message = %q", err.Error())
	}
}

func TestAPICodesArePropagatedWithTheirStatus(t *testing.T) {
	var err error = &marquekey.Error{Code: "trial_pending", Status: 404}
	var target *marquekey.Error
	if !errors.As(err, &target) || target.Status != 404 || err.Error() != "marquekey: trial_pending" {
		t.Errorf("propagated API error = %v", err)
	}
}
