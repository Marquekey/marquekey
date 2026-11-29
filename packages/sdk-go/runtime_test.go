package marquekey

import (
	"bytes"
	"context"
	"crypto/fips140"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"

	"marquekey.com/go/format"
)

const (
	fips140V1Env       = "MARQUEKEY_TEST_SDK_FIPS140_V1"
	fips140V1StateEnv  = "MARQUEKEY_TEST_SDK_FIPS140_V1_STATE"
	fips140V1PublicEnv = "MARQUEKEY_TEST_SDK_FIPS140_V1_PUBLIC_KEY"
)

func TestARuntimeWithoutMLDSAIsInvalidConfigAndLeavesTheStoredLicenseUntouched(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the package again with GOFIPS140=v1.0.0")
	}
	server := newTestServer(t)
	dir := t.TempDir()
	server.activated(t, server.config(FileStorage(dir))).Close()
	goBinary := filepath.Join(runtime.GOROOT(), "bin", "go")
	if _, err := os.Stat(goBinary); err != nil {
		goBinary = "go"
	}
	command := exec.Command(goBinary, "test", "-count=1", "-run", "^TestLoadUnderFIPS140V1$", ".")
	command.Env = append(os.Environ(), "GOFIPS140=v1.0.0", fips140V1Env+"=1", fips140V1StateEnv+"="+dir, fips140V1PublicEnv+"="+server.publicKey)
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("GOFIPS140=v1.0.0 run failed: %v\n%s", err, output)
	}
	license, err := Load(context.Background(), server.config(FileStorage(dir)))
	if err != nil || license.State() != StateValid {
		t.Fatalf("after the run without ML-DSA: %v", err)
	}
	license.Close()
}

func TestLoadUnderFIPS140V1(t *testing.T) {
	if os.Getenv(fips140V1Env) == "" {
		t.Skip("runs only from TestARuntimeWithoutMLDSAIsInvalidConfigAndLeavesTheStoredLicenseUntouched")
	}
	if fips140.Version() != "v1.0.0" {
		t.Fatalf("FIPS 140-3 module is %q, want v1.0.0", fips140.Version())
	}
	dir := os.Getenv(fips140V1StateEnv)
	before, err := os.ReadFile(filepath.Join(dir, storageFileName))
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Product: testProduct, PublicKeys: []string{os.Getenv(fips140V1PublicEnv)}, Storage: FileStorage(dir)}
	assertRuntime := func(name string, err error) {
		t.Helper()
		var failure *Error
		if !errors.As(err, &failure) || failure.Code != CodeInvalidConfig || failure.Cause != string(format.CauseRuntimeWithoutMLDSA) || failure.NextStep != format.RuntimeWithoutMLDSANextStep {
			t.Errorf("%s: got %#v, want invalid_config with runtime_without_mldsa", name, err)
		}
	}
	_, err = Load(context.Background(), cfg)
	assertRuntime("Load", err)
	_, err = Load(context.Background(), Config{Product: testProduct, Storage: MemoryStorage()})
	assertRuntime("Load without public keys", err)
	_, err = TrialURL(cfg, TrialOptions{})
	assertRuntime("TrialURL", err)
	_, err = ClaimTrial(context.Background(), cfg)
	assertRuntime("ClaimTrial", err)
	_, err = RedeemActivationCode(context.Background(), cfg, "code")
	assertRuntime("RedeemActivationCode", err)
	_, err = VerifyBrand(context.Background(), cfg, "", nil)
	assertRuntime("VerifyBrand", err)
	after, err := os.ReadFile(filepath.Join(dir, storageFileName))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("the stored license changed: %v", err)
	}
}

func TestTheRuntimeNextStepIsTheOneOfTheTypeScriptFormat(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "format", "src", "composite.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(source, []byte(`"`+format.RuntimeWithoutMLDSANextStep+`"`)) {
		t.Fatalf("RUNTIME_WITHOUT_MLDSA_NEXT_STEP differs from %q", format.RuntimeWithoutMLDSANextStep)
	}
}
