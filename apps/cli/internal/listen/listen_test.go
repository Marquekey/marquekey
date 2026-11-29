package listen

import (
	"testing"
)

func TestForwardToOnlyAcceptsLoopbackHTTPURLs(t *testing.T) {
	for _, accepted := range []string{"http://localhost:3000/hooks", "http://127.0.0.1/hooks", "http://[::1]:8080/", "https://localhost/hooks"} {
		if _, err := ParseForwardTo(accepted); err != nil {
			t.Errorf("%s: %v", accepted, err)
		}
	}
	for _, refused := range []string{"", "localhost:3000", "ftp://localhost/", "http://example.com/hooks", "http://10.0.0.1/", "http://user:pass@localhost/", "http://localhost.example.com/"} {
		if _, err := ParseForwardTo(refused); err == nil {
			t.Errorf("%s was accepted", refused)
		}
	}
}

func TestTheForwarderDialsOnlyLoopbackAddresses(t *testing.T) {
	if err := refuseOutsideLoopback("tcp", "127.0.0.1:80", nil); err != nil {
		t.Fatal(err)
	}
	if err := refuseOutsideLoopback("tcp6", "[::1]:80", nil); err != nil {
		t.Fatal(err)
	}
	if err := refuseOutsideLoopback("tcp", "192.0.2.1:80", nil); err == nil {
		t.Fatal("a public address was allowed")
	}
}
