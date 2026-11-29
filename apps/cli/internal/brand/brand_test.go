package brand

import "testing"

func TestTheUserAgentCarriesTheFixedNameAndVersion(t *testing.T) {
	if got := UserAgent("1.2.3"); len(got) < len("marquekey/1.2.3 (") || got[:len("marquekey/1.2.3 (")] != "marquekey/1.2.3 (" {
		t.Fatalf("user agent = %q", got)
	}
}

func TestVersionsCompareByNumbersAndDevelopmentVersionsAreRecognized(t *testing.T) {
	if CompareVersions("1.10.0", "1.9.9") != 1 || CompareVersions("1.0.0", "1.0.0-dev") != 0 || CompareVersions("0.9.0", "1.0.0") != -1 {
		t.Fatal("versions do not compare by number")
	}
	if !IsDevelopment("0.0.0-dev") || !IsDevelopment("") || IsDevelopment("1.0.0") {
		t.Fatal("development versions are not recognized")
	}
}
