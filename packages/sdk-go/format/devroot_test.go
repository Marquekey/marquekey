package format

import "testing"

func TestDevRootDependsOnTheBuild(t *testing.T) {
	chain := newTestChain(t, ModeDev, CapabilityLicenseIssue)
	live := newTestChain(t, ModeLive, CapabilityLicenseIssue)
	claims := testLicense(ModeDev)
	claims.Exp, claims.Cte = testNow+86400, nil
	license, err := SignLicense(claims, chain.issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	bundle, _ := FormatBundle(BundleParts{LeafTyp: TypLicense, Certificate: chain.certificate, Leaf: license})
	result, err := VerifyBundle(bundle, BundleOptions{Product: testProduct, Roots: []string{live.root}, DevRoot: chain.root, Now: testNow})
	if devRootHonored {
		if err != nil || result.Status != StatusValid || len(result.Warnings) != 0 {
			t.Fatalf("tagged build must honor the dev root: %+v %v", result, err)
		}
		return
	}
	if codeOf(err) != ErrUnknownRoot {
		t.Fatalf("default build must ignore the dev root: %v", err)
	}
	if _, err := VerifyBundle(bundle, BundleOptions{Product: testProduct, Roots: []string{live.root}, DevRoot: "not a key", Now: testNow}); codeOf(err) != ErrUnknownRoot {
		t.Fatalf("default build must not validate the dev root: %v", err)
	}
}
